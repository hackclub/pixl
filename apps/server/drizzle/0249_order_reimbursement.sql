-- Reimbursement orders get their own short fulfilment flow in the internal
-- dashboard (claim -> reimburse -> done): the buyer paid for the thing
-- themselves and the fulfiller pays them back through HCB, so there is nothing
-- to buy or ship. A fulfiller converts one order with "Convert to
-- reimbursement"; the fulfiller payout for it is 6 pixels (4 for a grant, 8 for
-- a normal item).
--
-- A reimbursement order also sets item_flow (migration 0245) so it is never
-- read as a grant, even when its item is in the grants category.
-- shop_order_unfulfillments.fulfillment_kind is free text and now also takes
-- 'reimbursement'.
--
-- Run against the orchard/CNPG database. Safe to re-run.
ALTER TABLE shop_orders
  ADD COLUMN IF NOT EXISTS is_reimbursement boolean NOT NULL DEFAULT false;
