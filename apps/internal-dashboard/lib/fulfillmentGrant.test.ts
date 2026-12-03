import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GRANT_FULFILLMENT_PAYOUT_PIXELS,
  ITEM_FULFILLMENT_PAYOUT_PIXELS,
  REIMBURSEMENT_FULFILLMENT_PAYOUT_PIXELS,
  fulfillmentPayoutPixels,
  isGrantOrder,
  isReimbursementOrder,
  usesGrantFlow,
  usesReimbursementFlow,
} from "./fulfillmentGrant";

describe("grant orders", () => {
  test("an order is a grant by item category or by the converted flag", () => {
    expect(isGrantOrder({ item_category: "grants" })).toBe(true);
    expect(isGrantOrder({ item_category: "other", is_grant: true })).toBe(true);
    expect(isGrantOrder({ item_category: "tech", is_grant: false })).toBe(false);
    expect(isGrantOrder({})).toBe(false);
    expect(isGrantOrder({ item_category: null, is_grant: null })).toBe(false);
  });

  test("an unfulfilled order switched to the item flow is not a grant unless converted back", () => {
    expect(isGrantOrder({ item_category: "grants", item_flow: true })).toBe(false);
    expect(isGrantOrder({ item_category: "grants", item_flow: false })).toBe(true);
    expect(isGrantOrder({ item_category: "grants", item_flow: true, is_grant: true })).toBe(true);
  });

  test("the fulfillment payout is 4 pixels for a grant, 6 for a reimbursement and 8 for any other item", () => {
    expect(GRANT_FULFILLMENT_PAYOUT_PIXELS).toBe(4);
    expect(REIMBURSEMENT_FULFILLMENT_PAYOUT_PIXELS).toBe(6);
    expect(ITEM_FULFILLMENT_PAYOUT_PIXELS).toBe(8);
    expect(fulfillmentPayoutPixels({ item_category: "grants" })).toBe(4);
    expect(fulfillmentPayoutPixels({ is_grant: true })).toBe(4);
    expect(fulfillmentPayoutPixels({ is_reimbursement: true })).toBe(6);
    expect(fulfillmentPayoutPixels({ item_category: "tech" })).toBe(8);
    expect(fulfillmentPayoutPixels({})).toBe(8);
  });

  test("a reimbursement order is never a grant, even in the grants category", () => {
    expect(isReimbursementOrder({ is_reimbursement: true })).toBe(true);
    expect(isReimbursementOrder({ is_reimbursement: false })).toBe(false);
    expect(isReimbursementOrder({})).toBe(false);
    expect(isGrantOrder({ item_category: "grants", is_reimbursement: true })).toBe(false);
    expect(isGrantOrder({ is_grant: true, is_reimbursement: true })).toBe(false);
    expect(fulfillmentPayoutPixels({ item_category: "grants", is_reimbursement: true })).toBe(6);
  });

  test("only new, claimed and finished reimbursements use the short flow", () => {
    const r = { is_reimbursement: true };
    for (const status of ["pending", "claimed", "done"]) expect(usesReimbursementFlow({ ...r, status })).toBe(true);
    for (const status of ["ordered", "credited", "shipped"]) expect(usesReimbursementFlow({ ...r, status })).toBe(false);
    expect(usesReimbursementFlow({ status: "claimed" })).toBe(false);
    expect(usesGrantFlow({ ...r, item_category: "grants", status: "claimed" })).toBe(false);
  });

  test("only new, claimed and finished grants use the short flow, in-flight item stages keep the old controls", () => {
    const g = { item_category: "grants" };
    for (const status of ["pending", "claimed", "done"]) expect(usesGrantFlow({ ...g, status })).toBe(true);
    for (const status of ["ordered", "credited", "shipped"]) expect(usesGrantFlow({ ...g, status })).toBe(false);
    expect(usesGrantFlow({ item_category: "tech", status: "claimed" })).toBe(false);
    expect(usesGrantFlow({ ...g, item_flow: true, status: "claimed" })).toBe(false);
  });
});

// actions.ts is a "use server" module full of DB calls, so these read the
// source (same approach as banPayout.test.ts) to pin the wiring.
const src = readFileSync(join(import.meta.dir, "../app/actions.ts"), "utf8");
function body(name: string): string {
  const start = src.indexOf(`export const ${name} = guardedAction(`);
  expect(start).toBeGreaterThan(-1);
  const next = src.indexOf("\nexport const ", start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

describe("grant actions wiring", () => {
  test("sendGrant checks ownership, grant-ness and the self-dealing guard, then settles in one transaction", () => {
    const b = body("sendGrant");
    expect(b).toContain("ownsOrder(access, order.claimed_by_slack");
    expect(b).toContain("orderIsGrant(order)");
    expect(b).toContain("isOwnOrder(");
    expect(b).toContain("completeGrant(");
    const helper = src.slice(src.indexOf("async function completeGrant"), src.indexOf("// Grant flow: claimed"));
    expect(helper).toContain("settleGrant(");
    expect(helper).toContain("GRANT_FULFILLMENT_PAYOUT_PIXELS");
  });

  test("unclaimOrder releases only claimed orders and clears the funding commitment", () => {
    const b = body("unclaimOrder");
    expect(b).toContain('guardedAction("unclaimOrder", "fulfiller"');
    expect(b).toContain("releaseOrderClaim(");
    expect(b).toContain("!access.isOwner");
    expect(b).toContain('order.status !== "claimed"');
    const ship = readFileSync(join(import.meta.dir, "fulfillmentShip.ts"), "utf8");
    const fn = ship.slice(ship.indexOf("export async function releaseOrderClaim"));
    expect(fn).toContain("status = 'pending'");
    expect(fn).toContain("claimed_by_slack = ${bySlack}");
    expect(fn).toContain("delete from fulfillment_commitments");
  });

  test("convertOrderToGrant only touches orders nothing has been bought for, and keeps the self-dealing guard", () => {
    const b = body("convertOrderToGrant");
    expect(b).toContain('.in("status", ["pending", "claimed"])');
    expect(b).toContain("isOwnOrder(");
  });

  test("fulfillOrder settles items atomically and pays by order kind", () => {
    const b = body("fulfillOrder");
    expect(b).toContain("fulfillmentPayoutPixels(");
    expect(b).toContain("settleItemFulfillment(");
    expect(b).toContain("isOwnOrder(");
    // A claimed reimbursement has its own form and must not be paid as an item.
    expect(b).toContain("order.is_reimbursement === true");
  });

  test("sendReimbursement checks ownership, kind and the self-dealing guard, then settles in one transaction at 6 pixels", () => {
    const b = body("sendReimbursement");
    expect(b).toContain('guardedAction("sendReimbursement", "fulfiller"');
    expect(b).toContain("ownsOrder(access, order.claimed_by_slack");
    expect(b).toContain("order.is_reimbursement !== true");
    expect(b).toContain("isOwnOrder(");
    expect(b).toContain("completeReimbursement(");
    const helper = src.slice(src.indexOf("async function completeReimbursement"), src.indexOf("// Reimbursement flow: claimed"));
    expect(helper).toContain("settleReimbursement(");
    expect(helper).toContain("REIMBURSEMENT_FULFILLMENT_PAYOUT_PIXELS");
  });

  test("convertOrderToReimbursement only touches unbought orders, refuses grants and keeps the self-dealing guard", () => {
    const b = body("convertOrderToReimbursement");
    expect(b).toContain('guardedAction("convertOrderToReimbursement", "fulfiller"');
    expect(b).toContain('.in("status", ["pending", "claimed"])');
    expect(b).toContain("isOwnOrder(");
    expect(b).toContain("orderIsGrant(order)");
    // item_flow keeps a grants-category order from being read as a grant.
    expect(b).toContain("item_flow: true");
  });

  test("unfulfillOrder is an owner correction that reopens the order and keeps the payout", () => {
    const b = body("unfulfillOrder");
    expect(b).toContain('guardedAction("unfulfillOrder", "owner"');
    expect(b).toContain('order.status !== "done" && order.status !== "shipped"');
    expect(b).toContain("unfulfillOrderInDb(");
    expect(b).toContain("refreshCommitmentAmount(");
    expect(b).toContain("order_unfulfilled");
    expect(b).toContain("payout kept");
    const ship = readFileSync(join(import.meta.dir, "fulfillmentShip.ts"), "utf8");
    const fn = ship.slice(ship.indexOf("export async function unfulfillOrder"));
    expect(fn).toContain("insert into shop_order_unfulfillments");
    expect(fn).toContain("fulfillment_pixels_paid");
    expect(fn).toContain("pixels_paid");
    expect(fn).toContain("fulfillment_kind");
  });
});
