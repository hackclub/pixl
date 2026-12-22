import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { listOrderClaimers, searchShopOrders } from "./shopOrderSearch";
import { parseFilters, type FilterSearchParams } from "./fulfillmentFilters";
import { FUNDING_ORDER_PREFIX } from "./eligibility/policy";

const url = process.env.PIXL_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("fulfillment search across all orders", () => {
  const name = "pixl_order_search_" + randomBytes(5).toString("hex");
  const admin = postgres(url!, { max: 1, onnotice: () => {} });
  let db: ReturnType<typeof postgres>;
  const player = "11111111-1111-4111-8111-111111111111";
  beforeAll(async () => {
    await admin.unsafe("create database " + name);
    const u = new URL(url!); u.pathname = "/" + name;
    db = postgres(u.toString(), { max: 3, onnotice: () => {} });
    await db.unsafe(`
      create table users (id uuid primary key, display_name text, real_name text, slack_id text);
      create table projects (id bigint primary key, user_id uuid, name text, repo_url text);
      create table shop_orders (id bigint primary key, user_id uuid, item_name text,
        option text, status text, claimed_by_slack text, flagged_at timestamptz, created_at timestamptz,
        item_id bigint, is_grant boolean default false, item_flow boolean default false, claimed_by text default '');
      create table shop_items (id bigint primary key, category text, region text, beacon_locked boolean default false);
      insert into users values ('11111111-1111-4111-8111-111111111111','Public','Private Name','UPLAYER');
      insert into projects values (1,'11111111-1111-4111-8111-111111111111','Mars Rover','https://github.com/test/rover');
      insert into shop_orders (id,user_id,item_name,option,status,claimed_by_slack,created_at)
        select g,'11111111-1111-4111-8111-111111111111',
          case when g=1 then 'Old Need' else 'Modern Item' end,
          '',case when g=1 then 'credited' else 'ordered' end,
          case when g=1 then 'USTAFF' else 'UOTHER' end,
          now() + g * interval '1 minute' from generate_series(1,250) g;
    `);
  });
  afterAll(async () => { await db?.end(); await admin.unsafe("drop database " + name + " with (force)"); await admin.end(); });
  test("search finds an old order omitted by newest 200", async () => {
    const rows = await searchShopOrders(undefined, "Old Need", 200, {}, db);
    expect(rows.map(r => Number(r.id))).toEqual([1]);
  });
  test("my queue filters by claim and multiple stages before the limit", async () => {
    const rows = await searchShopOrders(undefined, "Item", 200,
      { claimedBySlack: "UOTHER", stages: ["credited"] }, db);
    expect(rows).toHaveLength(0);
    const found = await searchShopOrders(undefined, "Need", 200,
      { claimedBySlack: "USTAFF", stages: ["credited"] }, db);
    expect(found).toHaveLength(1);
  });
  test("private player names are searchable only by their fulfiller or owner", async () => {
    expect(await searchShopOrders(undefined, "Private Name", 10,
      { viewerSlack: "URANDOM" }, db)).toHaveLength(0);
    expect(await searchShopOrders(undefined, "Private Name", 10,
      { viewerSlack: "USTAFF" }, db)).toHaveLength(1);
    expect(await searchShopOrders(undefined, "Private Name", 10,
      { viewerSlack: "URANDOM", allowPrivateNames: true }, db)).toHaveLength(10);
  });

  test("column filters OR within a group and AND across groups", async () => {
    await db.unsafe(`
      insert into shop_items values (1,'grants','US',false),(2,'tech','EUROPE',true),(3,'merch','US',false);
      insert into shop_orders (id,user_id,item_id,item_name,option,status,claimed_by_slack,claimed_by,created_at,is_grant,item_flow,flagged_at)
      select v.id, '11111111-1111-4111-8111-111111111111', v.item_id, v.name, '', 'pending', v.slack, v.who,
             now() - make_interval(days => v.days), v.is_grant, v.item_flow, case when v.flagged then now() end
      from (values
        (901, 1::bigint, 'Filter grant', 'UAAA', 'Ann', 10, false, false, false),
        (902, 2::bigint, 'Filter tech', 'UBBB', 'Bo', 1, false, false, true),
        (903, 3::bigint, 'Filter merch made grant', '', '', 4, true, false, false),
        (904, 1::bigint, 'Filter grant on item flow', '', '', 0, false, true, false),
        (905, null::bigint, '${FUNDING_ORDER_PREFIX}Filter', '', '', 0, false, false, false)
      ) as v(id,item_id,name,slack,who,days,is_grant,item_flow,flagged);
    `);
    const ids = async (params: FilterSearchParams) =>
      (await searchShopOrders(undefined, "", 500, { filters: parseFilters(params) }, db))
        .map((r) => Number(r.id)).filter((id) => id > 900).sort();
    expect(await ids({ type: "grants" })).toEqual([901, 903, 905]);
    expect(await ids({ type: "tech,other" })).toEqual([902, 904]);
    expect(await ids({ region: "EUROPE" })).toEqual([902]);
    expect(await ids({ flag: "flagged,beacon" })).toEqual([902]);
    expect(await ids({ by: "UAAA,UBBB" })).toEqual([901, 902]);
    expect(await ids({ wait: "3" })).toEqual([901, 903]);
    expect(await ids({ type: "grants", wait: "7" })).toEqual([901]);
    expect(await listOrderClaimers(db)).toContainEqual({ slack: "UAAA", name: "Ann" });
  });
});
