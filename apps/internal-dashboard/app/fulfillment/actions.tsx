"use server";

import { guardedAction } from "@/lib/guard";
import { getHydratedShopOrder } from "@/lib/db";
import { shipsProvider } from "@/lib/eligibility/ships";
import { renderOrderPane } from "./orderPane";

// Loads one order's detail pane for the fulfillment page, so selecting an
// order swaps the pane in place instead of re-rendering (and re-listing) the
// whole queue. Same role as the page (fulfiller), same PII rule (see
// renderOrderPane), and audited as order:<id> like every guarded action.
export const loadOrderDetail = guardedAction(
  "fulfillment.viewOrder",
  "fulfiller",
  async (access, input: { orderId: number }) => {
    const id = Number(input?.orderId);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const [order, ships] = await Promise.all([getHydratedShopOrder(id), shipsProvider().get()]);
    if (!order) return null;
    return { id, pane: await renderOrderPane(order, access, { ships }) };
  },
);
