// Grant orders skip the item pipeline (claim -> ordered -> credited -> shipped)
// and use a short one: claim -> send grant -> done. An order is a grant when its
// shop item is in the "grants" category, or a fulfiller converted that single
// order with "Convert to grant" (shop_orders.is_grant, migration 0240). An
// unfulfilled order can be pushed back onto the normal item flow even when its
// item is in the grants category (shop_orders.item_flow, migration 0245).
//
// Reimbursement orders use the same short flow (claim -> reimburse -> done): the
// buyer paid for the thing themselves and the fulfiller pays them back through
// HCB, so there is nothing to buy or ship. A fulfiller converts one order with
// "Convert to reimbursement" (shop_orders.is_reimbursement, migration 0249).

// Flat pixel payout to whoever fulfils an order, by kind. Credited by
// settleItemFulfillment (items), settleGrant (grants) and settleReimbursement
// (reimbursements) in lib/fulfillmentShip.ts.
export const ITEM_FULFILLMENT_PAYOUT_PIXELS = 8;
export const GRANT_FULFILLMENT_PAYOUT_PIXELS = 4;
export const REIMBURSEMENT_FULFILLMENT_PAYOUT_PIXELS = 6;

export interface GrantShaped {
  item_category?: string | null;
  is_grant?: boolean | null;
  // A fulfiller converted this order to the reimbursement flow (migration
  // 0249). Reimbursement orders are never grants; use isReimbursementOrder.
  is_reimbursement?: boolean | null;
  // Forces the normal item flow after an unfulfill. A manual conversion back
  // to grant (is_grant) wins, so this can never permanently disable the grant
  // form for an item.
  item_flow?: boolean | null;
}

export function isReimbursementOrder(order: GrantShaped): boolean {
  return order.is_reimbursement === true;
}

export function isGrantOrder(order: GrantShaped): boolean {
  if (isReimbursementOrder(order)) return false;
  if (order.is_grant === true) return true;
  if (order.item_flow === true) return false;
  return order.item_category === "grants";
}

export function fulfillmentPayoutPixels(order: GrantShaped): number {
  if (isReimbursementOrder(order)) return REIMBURSEMENT_FULFILLMENT_PAYOUT_PIXELS;
  return isGrantOrder(order) ? GRANT_FULFILLMENT_PAYOUT_PIXELS : ITEM_FULFILLMENT_PAYOUT_PIXELS;
}

// Grants are claimed and then sent in one step. Orders that were already moved
// past "claimed" by the old item flow (ordered/credited/shipped) keep the
// standard controls so nothing in flight gets stranded.
export function usesGrantFlow(order: GrantShaped & { status: string }): boolean {
  return isGrantOrder(order) && (order.status === "pending" || order.status === "claimed" || order.status === "done");
}

// The grant stepper: New -> Claimed -> Grant sent.
export const GRANT_STAGES = ["pending", "claimed", "done"] as const;
export const GRANT_STAGE_LABEL: Record<(typeof GRANT_STAGES)[number], string> = {
  pending: "New",
  claimed: "Claimed",
  done: "Grant sent",
};
export const GRANT_STAGE_HINT: Record<(typeof GRANT_STAGES)[number], string> = {
  pending: "Request received",
  claimed: "Assigned; grant not sent yet",
  done: "HCB grant sent to the buyer's email",
};

// Reimbursements are claimed and then paid back in one step, like grants.
export function usesReimbursementFlow(order: GrantShaped & { status: string }): boolean {
  return isReimbursementOrder(order) && (order.status === "pending" || order.status === "claimed" || order.status === "done");
}

// The reimbursement stepper: New -> Claimed -> Reimbursed.
export const REIMBURSEMENT_STAGES = ["pending", "claimed", "done"] as const;
export const REIMBURSEMENT_STAGE_LABEL: Record<(typeof REIMBURSEMENT_STAGES)[number], string> = {
  pending: "New",
  claimed: "Claimed",
  done: "Reimbursed",
};
export const REIMBURSEMENT_STAGE_HINT: Record<(typeof REIMBURSEMENT_STAGES)[number], string> = {
  pending: "Request received",
  claimed: "Assigned; buyer not reimbursed yet",
  done: "Buyer paid back through HCB",
};
