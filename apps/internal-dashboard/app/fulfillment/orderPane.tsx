import type { AdminAccess } from "@/lib/roles";
import {
  buyerCountriesByUserId,
  buyerDetailsByUserId,
  listOrderUnfulfillments,
  type BuyerDetails,
  type ShopOrderRow,
} from "@/lib/db";
import { canSeeBuyerDetails, isOwnOrder } from "@/lib/fulfillmentAccess";
import { evaluateOrders } from "@/lib/eligibility/evidence";
import type { EligibilityResult } from "@/lib/eligibility/engine";
import type { ShipsView } from "@/lib/eligibility/ships";
import { orderFingerprint, setCachedEligibility } from "@/lib/eligibilityListCache";
import { lastUpdated } from "@/lib/fulfillmentView";
import { OrderDetail } from "./OrderDetail";

// The one place the selected order's detail pane is assembled, used by the
// full page render and by the loadOrderDetail action (one order, no list).
// Buyer PII is decrypted only when canSeeBuyerDetails allows it; everyone
// else gets the buyer's country.
export async function renderOrderPane(
  order: ShopOrderRow,
  access: AdminAccess,
  opts: { eligibility?: EligibilityResult | null; ships?: ShipsView | null } = {},
) {
  const me = access.session.slackId;
  const canSee = canSeeBuyerDetails(order, access);
  const evaluate = async (): Promise<EligibilityResult | null> => {
    if (opts.eligibility !== undefined) return opts.eligibility;
    try {
      const fresh = await evaluateOrders([order], { liveAirtable: true, ships: opts.ships ?? undefined });
      const r = fresh.get(Number(order.id)) ?? null;
      if (r) setCachedEligibility(Number(order.id), orderFingerprint(order, lastUpdated(order)), r);
      return r;
    } catch (e) {
      console.error("fulfillment eligibility (selected)", (e as Error).message);
      return null;
    }
  };
  const [buyerDetails, buyerCountries, history, eligibility] = await Promise.all([
    canSee ? buyerDetailsByUserId([order.user_id]) : Promise.resolve(new Map<string, BuyerDetails>()),
    canSee ? Promise.resolve(new Map<string, string>()) : buyerCountriesByUserId([order.user_id]),
    listOrderUnfulfillments(Number(order.id)),
    evaluate(),
  ]);
  return (
    <OrderDetail
      // Keyed on status too, so a claim or fulfil re-plays the entrance and
      // the new current step pops.
      key={`${order.id}-${order.status}-${order.flagged_at ? "f" : ""}`}
      order={order}
      buyer={canSee ? buyerDetails.get(order.user_id) : undefined}
      country={canSee ? undefined : (buyerCountries.get(order.user_id) ?? "")}
      requesterName={canSee ? order.player_name : order.player_display_name}
      ownOrder={isOwnOrder(order, me, access.isOwner)}
      mine={order.claimed_by_slack === me}
      canManage={access.isOwner}
      eligibility={eligibility}
      history={history}
    />
  );
}
