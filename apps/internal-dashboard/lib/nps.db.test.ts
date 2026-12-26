import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { listNpsRows, setNpsDismissed } from "./nps";

const url = process.env.PIXL_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("NPS rows with experience facts", () => {
  const name = "pixl_nps_" + randomBytes(5).toString("hex");
  const admin = postgres(url!, { max: 1, onnotice: () => {} });
  let db: ReturnType<typeof postgres>;
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  beforeAll(async () => {
    await admin.unsafe("create database " + name);
    const u = new URL(url!); u.pathname = "/" + name;
    db = postgres(u.toString(), { max: 3, onnotice: () => {} });
    await db.unsafe(`
      create table users (id uuid primary key, slack_id text, display_name text, created_at timestamp not null);
      create table admins (slack_id text);
      create table fulfillers (slack_user_id text);
      create table helpers (slack_user_id text);
      create table bans (user_id uuid, expires_at timestamptz, lifted_at timestamptz);
      create table projects (id bigint primary key, user_id uuid, status text, approved_hours real,
        hackatime_seconds int not null default 0, shipped_at timestamptz, first_shipped_at timestamptz,
        rejected_at timestamptz, banned_at timestamptz);
      create table review_audits (id bigint primary key, project_id bigint, verdict text, created_at timestamptz);
      create table shop_orders (id bigint primary key, user_id uuid, status text, created_at timestamptz,
        fulfilled_at timestamptz, done_at timestamptz, shipped_at timestamptz);
      create table tickets (msg_ts text primary key, opened_by_slack_id text, created_at timestamptz);
      create table nps_responses (id bigserial primary key, user_id uuid, wave text, score smallint,
        reason text not null default '', ratings jsonb not null default '{}', fix_text text not null default '',
        created_at timestamptz, dismissed_at timestamptz, dismissed_by text);

      insert into users values ('${A}','UA','Ann','2026-10-01'), ('${B}','UB','Bo','2026-11-20');
      insert into helpers values ('UB');
      -- A: one project reviewed after 48h, one shipped and still waiting at answer time,
      -- one shipped after answering (must not count).
      insert into projects values
        (1,'${A}','approved',12,36000,'2026-11-01','2026-11-01',null,null),
        (2,'${A}','shipped',null,7200,'2026-11-28','2026-11-28',null,null),
        (3,'${A}','shipped',null,99999,'2026-12-10','2026-12-10',null,null),
        -- Banned before answering: left out. Banned after: still counts.
        (4,'${A}','shipped',null,360000,'2026-11-02','2026-11-02',null,'2026-11-15'),
        (5,'${B}','shipped',null,3600,'2026-11-25','2026-11-25',null,'2026-12-20');
      insert into review_audits values (1,1,'needs_changes','2026-11-03'), (2,1,'approved','2026-11-05');
      -- A: one order fulfilled in 4 days, one fulfilled only after answering (still open then).
      insert into shop_orders values
        (1,'${A}','done','2026-11-06',null,'2026-11-10',null),
        (2,'${A}','shipped','2026-11-25','2026-12-05',null,null),
        (3,'${A}','cancelled','2026-11-25',null,null,null);
      insert into tickets values ('1','UA','2026-11-02'), ('2','UA','2026-12-15');
      insert into nps_responses (user_id,wave,score,reason,created_at) values
        ('${A}','2026-12',4,'slow','2026-12-01'),
        ('${B}','2026-12',10,'','2026-12-02');
    `);
  });
  afterAll(async () => { await db?.end(); await admin.unsafe("drop database " + name + " with (force)"); await admin.end(); });

  test("counts everything as of the moment the player answered", async () => {
    const rows = await listNpsRows(db);
    const a = rows.find((r) => r.score === 4)!;
    expect(a.shipped).toBe(2);
    expect(a.hackatimeHours).toBe(12);
    expect(a.approvedHours).toBe(12);
    expect(a.avgReviewWaitHours).toBeCloseTo(48, 5);
    expect(a.waitingOnReview).toBe(true);
    expect(a.changesRequested).toBe(true);
    expect(a.orders).toBe(2);
    expect(a.avgFulfilDays).toBeCloseTo(4, 5);
    expect(a.openOrders).toBe(1);
    expect(a.tickets).toBe(1);
    expect(a.tenureDays).toBeCloseTo(61, 0);
    expect(a.isStaff).toBe(false);
  });

  test("raffle facts are judged today, not at answer time", async () => {
    const before = await listNpsRows(db);
    const b = before.find((r) => r.score === 10)!;
    // B's only project was banned after they answered: no longer counts.
    expect(b.shippedNow).toBe(false);
    expect(before.find((r) => r.score === 4)!.shippedNow).toBe(true);
    expect(b.bannedNow).toBe(false);
    await db.unsafe(`insert into bans values ('${B}', null, null)`);
    expect((await listNpsRows(db)).find((r) => r.score === 10)!.bannedNow).toBe(true);
    await db.unsafe("update bans set lifted_at = now()");
    expect((await listNpsRows(db)).find((r) => r.score === 10)!.bannedNow).toBe(false);
  });

  test("dismissing flags an answer once, and restoring undoes it", async () => {
    const id = (await listNpsRows(db)).find((r) => r.score === 4)!.id;
    const flag = async () => (await listNpsRows(db)).find((r) => r.id === id)!.dismissed;
    expect(await setNpsDismissed(id, true, "UOWNER", db)).toBe(true);
    expect(await setNpsDismissed(id, true, "UOWNER", db)).toBe(false);
    expect(await flag()).toBe(true);
    expect(await setNpsDismissed(id, false, "UOWNER", db)).toBe(true);
    expect(await flag()).toBe(false);
    expect(await setNpsDismissed(999999, true, "UOWNER", db)).toBe(false);
  });

  test("the page still reads before the dismissal columns exist", async () => {
    await db.unsafe("alter table nps_responses rename column dismissed_at to later");
    try {
      const rows = await listNpsRows(db);
      expect(rows.every((r) => !r.dismissed && !r.canDismiss)).toBe(true);
    } finally {
      await db.unsafe("alter table nps_responses rename column later to dismissed_at");
    }
  });

  test("a project banned after answering still counts", async () => {
    const rows = await listNpsRows(db);
    const b = rows.find((r) => r.score === 10)!;
    expect(b).toMatchObject({ shipped: 1, hackatimeHours: 1, waitingOnReview: true, orders: 0, tickets: 0, avgReviewWaitHours: null, avgFulfilDays: null, isStaff: true });
    for (const r of rows) expect(Object.keys(r)).not.toContain("userId");
  });
});
