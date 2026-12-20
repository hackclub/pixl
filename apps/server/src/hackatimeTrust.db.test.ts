import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import type { HackatimeTrust } from "./hackatime/api.js";

const adminUrl = process.env.PIXL_TEST_DATABASE_URL;

if (!adminUrl) {
  test("Hackatime trust sweep tests need a Postgres", () => {
    throw new Error(
      "PIXL_TEST_DATABASE_URL is not set. Start one with: docker run -d --name pixl-test-pg -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:16 " +
        "then PIXL_TEST_DATABASE_URL=postgres://postgres:test@localhost:55432/postgres bun test src/hackatimeTrust.db.test.ts",
    );
  });
} else {
  const dbName = `pixl_ht_${randomBytes(4).toString("hex")}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  const goodUrl = new URL(adminUrl);
  goodUrl.pathname = `/${dbName}`;

  let db: postgres.Sql;
  let connect: (url: string | null) => Promise<void>;
  const setEnv: string[] = [];

  async function createUser(slackId: string, pixels = 0): Promise<string> {
    const [row] = await db<{ id: string }[]>`
      insert into users (oauth_provider, oauth_id, display_name, slack_id, pixels)
      values ('test', ${randomBytes(6).toString("hex")}, 'Test Player', ${slackId}, ${pixels})
      returning id
    `;
    return row.id;
  }

  async function createOrder(
    userId: string,
    status: string,
    price: number,
    itemName: string,
  ): Promise<number> {
    const [row] = await db<{ id: string }[]>`
      insert into shop_orders (user_id, item_name, price, status)
      values (${userId}, ${itemName}, ${price}, ${status})
      returning id
    `;
    return Number(row.id);
  }

  async function pixelsOf(userId: string): Promise<number> {
    const [row] = await db<{ pixels: string }[]>`select pixels from users where id = ${userId}`;
    return Number(row.pixels);
  }

  beforeAll(async () => {
    await admin.unsafe(`create database ${dbName}`);
    db = postgres(goodUrl.toString(), { max: 1, onnotice: () => {} });
    const dir = join(import.meta.dirname, "..", "drizzle");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      await db.unsafe(readFileSync(join(dir, file), "utf8"));
    }
    if (process.env.JWT_SECRET === undefined) {
      process.env.JWT_SECRET = randomBytes(16).toString("hex");
      setEnv.push("JWT_SECRET");
    }
    const pgCompat = await import("./db/pgCompat.js");
    connect = pgCompat.connectForTests;
    await connect(goodUrl.toString());
    const [{ name }] = await pgCompat.sql.unsafe("select current_database() as name");
    if (name !== dbName) throw new Error(`refusing to run against ${name}`);
  }, 120_000);

  afterAll(async () => {
    await connect?.(null);
    for (const key of setEnv) delete process.env[key];
    await db?.end();
    await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  async function runSweep(
    trust: Record<string, HackatimeTrust | null>,
    opts: { recheckMs?: number; budgetMs?: number; duringFetch?: (slackId: string) => Promise<void> } = {},
  ) {
    const { sweepHackatimeTrust } = await import("./hackatimeTrust.js");
    const fetched: string[] = [];
    const dms: { slackId: string; text: string }[] = [];
    const result = await sweepHackatimeTrust({
      fetchTrust: async (slackId) => {
        fetched.push(slackId);
        await opts.duringFetch?.(slackId);
        return trust[slackId] ?? null;
      },
      notifyDm: async (slackId, text) => {
        dms.push({ slackId, text });
        return true;
      },
      recheckMs: opts.recheckMs,
      budgetMs: opts.budgetMs,
      pageSize: 50,
      concurrency: 4,
    });
    return { result, fetched, dms };
  }

  describe("Hackatime red trust enforcement", () => {
    test("red trust bans, refunds pending orders, flags in-flight orders and notifies once", async () => {
      const { AUTO_TRUST_ACTOR, AUTO_TRUST_BAN_REASON } = await import("./hackatimeTrust.js");
      const slackId = `URED${randomBytes(5).toString("hex").toUpperCase()}`;
      const userId = await createUser(slackId, 0);
      const pendingId = await createOrder(userId, "pending", 50, "Pending Item");
      const creditedId = await createOrder(userId, "credited", 25, "Credited Item");
      const claimedId = await createOrder(userId, "claimed", 30, "Claimed Grant");
      const orderedId = await createOrder(userId, "ordered", 40, "Ordered Item");
      const racingId = await createOrder(userId, "pending", 20, "Recently Claimed Item");
      const recordedSpendId = await createOrder(userId, "pending", 60, "Pending with a receipt");
      await db`update shop_orders set hcb_link = 'https://hcb.example/receipt' where id = ${recordedSpendId}`;
      await db`update shop_orders set flagged_at = now(), flagged_by = 'Staff', flag_note = 'Over budget' where id = ${claimedId}`;
      const shippedId = await createOrder(userId, "shipped", 10, "Shipped Item");

      const { result, fetched, dms } = await runSweep({ [slackId]: { level: "red" } }, {
        duringFetch: async () => {
          await db`update shop_orders set status = 'claimed' where id = ${racingId}`;
        },
      });

      expect(fetched).toEqual([slackId]);
      expect(result.banned).toBe(1);
      expect(result.ordersCancelled).toBe(1);
      expect(result.ordersFlagged).toBe(5);

      const bans = await db`
        select reason, banned_by, expires_at, lifted_at from bans where user_id = ${userId}
      `;
      expect(bans).toHaveLength(1);
      expect(bans[0].reason).toBe(AUTO_TRUST_BAN_REASON);
      expect(bans[0].banned_by).toBe(AUTO_TRUST_ACTOR);
      expect(bans[0].expires_at).toBeNull();
      expect(bans[0].lifted_at).toBeNull();

      const orders = await db`
        select id, status, flagged_at, flagged_by, flag_note from shop_orders where user_id = ${userId} order by id
      `;
      expect(Number(orders[0].id)).toBe(pendingId);
      expect(orders.map((o) => o.status)).toEqual(["cancelled", "credited", "claimed", "ordered", "claimed", "pending", "shipped"]);
      expect(orders.filter((o) => o.flagged_at).map((o) => Number(o.id))).toEqual([creditedId, claimedId, orderedId, racingId, recordedSpendId]);
      expect(orders.find((o) => Number(o.id) === claimedId)?.flag_note).toContain("Over budget");
      expect(orders.find((o) => Number(o.id) === claimedId)?.flagged_by).toBe("Staff");
      expect(orders.find((o) => Number(o.id) === shippedId)?.flagged_at).toBeNull();

      expect(await pixelsOf(userId)).toBe(50);
      const refunds = await db`
        select amount, reason, created_by from pixel_transactions
        where user_id = ${userId} and reason = 'shop_refund' order by id
      `;
      expect(refunds.map((r) => Number(r.amount))).toEqual([50]);
      expect(refunds.every((r) => r.created_by === AUTO_TRUST_ACTOR)).toBe(true);

      const notifications = await db`
        select title, body from notifications where user_id = ${userId} order by id
      `;
      expect(notifications.map((n) => n.title)).toEqual([
        "Order cancelled",
        "Banned from Pixl",
      ]);
      const banNotice = notifications.find((n) => n.title === "Banned from Pixl")!;
      expect(banNotice.body).toContain("permanently banned");
      expect(banNotice.body).toContain(AUTO_TRUST_BAN_REASON);
      expect(banNotice.body).toContain("open order was cancelled and 50 pixels refunded");

      const actions = await db`
        select action from mod_actions where user_id = ${userId} order by id
      `;
      expect(actions.map((a) => a.action)).toEqual(["ban", "order_cancelled", ...Array(5).fill("order_flagged")]);

      const trustRows = await db`
        select trust_level from hackatime_trust where user_id = ${userId}
      `;
      expect(trustRows[0].trust_level).toBe("red");

      expect(dms).toHaveLength(1);
      expect(dms[0].slackId).toBe(slackId);
      expect(dms[0].text).toContain("permanently banned");
      expect(dms[0].text).toContain("open order was cancelled and 50 pixels refunded");

      // Fresh cache means the next sweep doesn't hammer Hackatime again or
      // duplicate the ban/notification.
      const second = await runSweep({ [slackId]: { level: "red" } });
      expect(second.fetched).not.toContain(slackId);
      expect(second.dms.filter((d) => d.slackId === slackId)).toHaveLength(0);
      const bansAfter = await db`select id from bans where user_id = ${userId}`;
      expect(bansAfter).toHaveLength(1);

      await db`update hackatime_trust set checked_at = now() - interval '3 hours' where user_id = ${userId}`;
      const rechecked = await runSweep({ [slackId]: { level: "red" } });
      expect(rechecked.fetched).toEqual([slackId]);
      expect(rechecked.result.ordersFlagged).toBe(0);
    });

    test("blue/green trust is cached without banning or notifying", async () => {
      const slackId = `UBLUE${randomBytes(5).toString("hex").toUpperCase()}`;
      const userId = await createUser(slackId, 12);
      await createOrder(userId, "pending", 50, "Pending Item");

      const { result, fetched, dms } = await runSweep({ [slackId]: { level: "blue" } });

      expect(fetched).toEqual([slackId]);
      expect(result.banned).toBe(0);
      expect(result.ordersCancelled).toBe(0);
      expect(await db`select id from bans where user_id = ${userId}`).toHaveLength(0);
      expect(await db`select id from notifications where user_id = ${userId}`).toHaveLength(0);
      expect(await pixelsOf(userId)).toBe(12);
      expect(dms).toHaveLength(0);
      const trustRows = await db`
        select trust_level from hackatime_trust where user_id = ${userId}
      `;
      expect(trustRows[0].trust_level).toBe("blue");

      // If Hackatime later reports red, a fresh cache must still wait out its
      // recheck window before making another lookup.
      const second = await runSweep({ [slackId]: { level: "red" } });
      expect(second.fetched).not.toContain(slackId);
      expect(await db`select id from bans where user_id = ${userId}`).toHaveLength(0);
    });

    test("a failed Hackatime lookup never bans, and is retried after the recheck window", async () => {
      const slackId = `UFAIL${randomBytes(5).toString("hex").toUpperCase()}`;
      const userId = await createUser(slackId, 0);

      const first = await runSweep({ [slackId]: null });
      expect(first.fetched).toEqual([slackId]);
      expect(await db`select id from bans where user_id = ${userId}`).toHaveLength(0);
      expect(await db`select id from notifications where user_id = ${userId}`).toHaveLength(0);
      const cached = await db`
        select trust_level from hackatime_trust where user_id = ${userId}
      `;
      expect(cached).toHaveLength(1);
      expect(cached[0].trust_level).toBe("");

      await db`
        update hackatime_trust set checked_at = now() - interval '3 hours'
        where user_id = ${userId}
      `;
      const second = await runSweep({ [slackId]: { level: "red" } });
      expect(second.fetched).toContain(slackId);
      const bans = await db`select id from bans where user_id = ${userId}`;
      expect(bans).toHaveLength(1);
    });

    test("red trust cancels pending orders even when the player already has a manual ban", async () => {
      const slackId = `UMANU${randomBytes(5).toString("hex").toUpperCase()}`;
      const userId = await createUser(slackId, 0);
      await createOrder(userId, "pending", 30, "Pending Item");
      await db`
        insert into bans (user_id, reason, banned_by)
        values (${userId}, 'Manual reason', 'Staff')
      `;

      const { result, dms } = await runSweep({ [slackId]: { level: "red" } });

      expect(result.banned).toBe(0);
      expect(result.ordersCancelled).toBe(1);
      const bans = await db`select reason, banned_by from bans where user_id = ${userId}`;
      expect(bans).toHaveLength(1);
      expect(bans[0].reason).toBe("Manual reason");
      expect(await pixelsOf(userId)).toBe(30);

      const orders = await db`
        select status from shop_orders where user_id = ${userId}
      `;
      expect(orders[0].status).toBe("cancelled");
      const notifications = await db`
        select title from notifications where user_id = ${userId} order by id
      `;
      expect(notifications.map((n) => n.title)).toEqual(["Order cancelled", "Orders cancelled"]);
      const actions = await db`
        select action from mod_actions where user_id = ${userId}
      `;
      expect(actions.map((a) => a.action)).toEqual(["order_cancelled"]);
      expect(dms).toHaveLength(1);
      expect(dms[0].text).toContain("open order was cancelled and 30 pixels refunded");
    });

    test("lifting a manual ban that covered first red detection suppresses the same red period", async () => {
      const slackId = "UMANUALAPPEAL";
      const userId = await createUser(slackId);
      await db`insert into bans (user_id, reason, banned_by) values (${userId}, 'Manual reason', 'Staff')`;
      const red = { [slackId]: { level: "red" } };
      expect((await runSweep(red)).result.banned).toBe(0);
      await db`update bans set lifted_at = now() where user_id = ${userId}`;
      const orderId = await createOrder(userId, "pending", 30, "After manual lift");
      const recheck = { recheckMs: 0 };

      const samePeriod = await runSweep(red, recheck);
      expect(samePeriod.result.banned).toBe(0);
      expect(samePeriod.result.ordersCancelled).toBe(0);
      expect((await db`select status from shop_orders where id = ${orderId}`)[0].status).toBe("pending");

      await runSweep({ [slackId]: { level: "green" } }, recheck);
      expect((await runSweep(red, recheck)).result.banned).toBe(1);
    });

    test("a purchase admitted before the sweep is cancelled and later purchases are refused", async () => {
      const { canCreateShopOrder } = await import("./shopOrderAuthorization.js");
      const slackId = "UORDERLOCK";
      const userId = await createUser(slackId);
      const admitted = Promise.withResolvers<void>();
      const lookup = Promise.withResolvers<void>();
      const purchase = db.begin(async (tx) => {
        expect(await canCreateShopOrder(tx, userId)).toBe(true);
        admitted.resolve();
        await lookup.promise;
        const [order] = await tx`
          insert into shop_orders (user_id, item_name, price, status)
          values (${userId}, 'In-flight order', 25, 'pending')
          returning id
        `;
        return order.id;
      });

      await admitted.promise;
      const sweep = runSweep({ [slackId]: { level: "red" } }, {
        duringFetch: async (id) => {
          if (id === slackId) lookup.resolve();
        },
      });
      const [orderId, { result }] = await Promise.all([purchase, sweep]);
      expect(result.banned).toBe(1);
      expect(result.ordersCancelled).toBe(1);
      expect((await db`select status from shop_orders where id = ${orderId}`)[0].status).toBe("cancelled");
      expect(await db.begin((tx) => canCreateShopOrder(tx, userId))).toBe(false);
    });

    test("an order waiting on the sweep lock sees the ban committed while it waited", async () => {
      const { lockPlayerShopOrders, canCreateShopOrder } = await import("./shopOrderAuthorization.js");
      const { sql } = await import("./db/pgCompat.js");
      const userId = await createUser("UORDERWAIT");
      let buying: Promise<boolean> | undefined;
      await db.begin(async (tx) => {
        await lockPlayerShopOrders(tx, userId);
        await tx`insert into bans (user_id, reason, banned_by) values (${userId}, 'Red', 'Auto-mod')`;
        buying = sql.begin((buy) => canCreateShopOrder(buy, userId));
        const deadline = Date.now() + 2000;
        do {
          const [row] = await tx`select exists (
            select 1 from pg_locks
            where database = (select oid from pg_database where datname = current_database())
              and locktype = 'advisory' and not granted
          ) as waiting`;
          if (row.waiting) return;
          await Bun.sleep(5);
        } while (Date.now() < deadline);
        throw new Error("Order did not wait for the sweep lock");
      });
      expect(await buying).toBe(false);
    });

    test("staff lift remains effective until a verified non-red status ends the red period", async () => {
      const slackId = "UAPPEAL01";
      const userId = await createUser(slackId);
      const red = { [slackId]: { level: "red" } };
      expect((await runSweep(red)).result.banned).toBe(1);
      await db`update bans set lifted_at = now() where user_id = ${userId}`;
      const orderId = await createOrder(userId, "pending", 30, "After appeal");
      const recheck = { recheckMs: 0 };

      await runSweep({ [slackId]: null }, recheck);
      const appealed = await runSweep(red, recheck);
      expect(appealed.result.banned).toBe(0);
      expect(appealed.result.ordersCancelled).toBe(0);
      expect(appealed.dms).toHaveLength(0);
      expect((await db`select status from shop_orders where id = ${orderId}`)[0].status).toBe("pending");

      await runSweep({ [slackId]: { level: "green" } }, recheck);
      const newFlag = await runSweep(red, recheck);
      expect(newFlag.result.banned).toBe(1);
      expect(newFlag.result.ordersCancelled).toBe(1);
    });

    test("a changed Slack binding discards an in-flight trust result and invalidates fresh cache", async () => {
      const oldId = "UOLDTRUST";
      const newId = "UNEWTRUST";
      const userId = await createUser(oldId);
      await createOrder(userId, "pending", 25, "Pending Item");
      await runSweep({ [oldId]: { level: "blue" } });

      const stale = await runSweep({ [oldId]: { level: "red" } }, {
        recheckMs: 0,
        duringFetch: async (slackId) => {
          if (slackId === oldId) await db`update users set slack_id = ${newId} where id = ${userId}`;
        },
      });
      expect(stale.result.banned).toBe(0);
      expect(stale.result.ordersCancelled).toBe(0);
      expect(stale.dms).toHaveLength(0);
      expect((await db`select slack_id, trust_level from hackatime_trust where user_id = ${userId}`)[0])
        .toEqual({ slack_id: oldId, trust_level: "blue" });

      const current = await runSweep({ [newId]: { level: "green" } });
      expect(current.fetched).toContain(newId);
      expect((await db`select slack_id, trust_level from hackatime_trust where user_id = ${userId}`)[0])
        .toEqual({ slack_id: newId, trust_level: "green" });
    });

    test("red trust with no orders still bans and sends one ban notice", async () => {
      const slackId = `UNONE${randomBytes(5).toString("hex").toUpperCase()}`;
      const userId = await createUser(slackId, 0);

      const { result, dms } = await runSweep({ [slackId]: { level: "red" } });

      expect(result.banned).toBe(1);
      expect(result.ordersCancelled).toBe(0);
      const notifications = await db`
        select title, body from notifications where user_id = ${userId}
      `;
      expect(notifications).toHaveLength(1);
      expect(notifications[0].title).toBe("Banned from Pixl");
      expect(notifications[0].body).not.toContain("open order");
      expect(dms).toHaveLength(1);
      expect(dms[0].text).toContain("permanently banned");
    });
  });
}
