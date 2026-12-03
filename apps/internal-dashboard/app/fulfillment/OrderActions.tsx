import { cancelOrder, clearOrderFlag, claimOrder, convertOrderToGrant, convertOrderToReimbursement, flagOrderOverBudget, fulfillOrder, reassignOrder, sendGrant, sendReimbursement, unclaimOrder, unfulfillOrder, updateOrderFulfillmentInfo } from "@/app/actions";
import type { ShopOrderRow } from "@/lib/db";
import { isGrantOrder, isReimbursementOrder } from "@/lib/fulfillmentGrant";
import { ActionButton, Details, Field, Input, Muted, NativeSelect, Textarea } from "@/app/_ui/ui";
import { orderBudgetUsd } from "./shared";

// Corrects the HCB link / actual cost / delivery info after the fact. Deliberately
// not gated by `actionable`: a typo'd link or a wrong cost still needs fixing
// once an order is done. Owner-only, same as updateOrderFulfillmentInfo.
export function EditFulfillmentInfo({ order: o }: { order: ShopOrderRow }) {
  return (
    <Details summary="Edit HCB link, cost, delivery info or source URL">
      <form action={updateOrderFulfillmentInfo} className="fw-order-action-form">
        <input type="hidden" name="id" value={o.id} />
        <div className="fw-order-action-fields">
          <Field label="HCB link">
            <Input name="hcbLink" type="url" maxLength={300} required defaultValue={o.hcb_link} />
          </Field>
          <Field label="Actual cost ($)">
            <Input
              name="actualCostUsd"
              type="number"
              min="0"
              step="0.01"
              required
              defaultValue={o.actual_cost_usd !== null ? Number(o.actual_cost_usd) : undefined}
            />
          </Field>
          <Field label="Delivery info" hint="Optional; any delivery details">
            <Input name="tracking" maxLength={120} defaultValue={o.tracking} />
          </Field>
          <Field label="Bought from" hint="Saved onto the item for the next fulfiller">
            <Input
              name="sourceUrl"
              type="url"
              maxLength={500}
              defaultValue={o.item_source_url ?? ""}
              placeholder="https://..."
            />
          </Field>
        </div>
        <div className="fw-order-action-buttons">
          <ActionButton variant="outline" pendingLabel="Saving...">
            Save changes
          </ActionButton>
        </div>
      </form>
    </Details>
  );
}

// Sourcing escalation. A fulfiller who can't buy the item for what the player's
// pixels are worth flags it here instead of ordering it over budget; an owner
// clears the flag once they've decided what to do about it.
export function FlagControls({ order: o, canManage, budget }: { order: ShopOrderRow; canManage: boolean; budget: string }) {
  if (o.flagged_at) {
    if (!canManage) return null;
    return (
      <form action={clearOrderFlag}>
        <input type="hidden" name="id" value={o.id} />
        <ActionButton variant="outline" size="sm" pendingLabel="Clearing..." icon="checkmark">
          Clear flag
        </ActionButton>
      </form>
    );
  }
  return (
    <Details summary={`Can't source it for $${budget}?`}>
      <form action={flagOrderOverBudget} className="fw-order-flag-form">
        <input type="hidden" name="id" value={o.id} />
        <Field label="What's the cheapest you found, and where?">
          <Input name="flagNote" maxLength={300} required placeholder="Cheapest is $95 on Amazon, $88 refurb on eBay" />
        </Field>
        <ActionButton variant="danger" pendingLabel="Flagging..." icon="flag">
          Flag over budget
        </ActionButton>
      </form>
    </Details>
  );
}

// Switches one order to the short grant flow. Only offered while nothing has
// been bought yet, for grant-shaped orders on items that aren't tagged grants.
function ConvertToGrant({ order: o }: { order: ShopOrderRow }) {
  return (
    <form action={convertOrderToGrant}>
      <input type="hidden" name="id" value={o.id} />
      <ActionButton
        variant="outline"
        size="sm"
        pendingLabel="Converting..."
        icon="send"
        confirm="Switch this order to the grant flow? It skips the purchase, receipt and delivery info steps: you just send the HCB grant to the buyer's email."
      >
        Convert to grant
      </ActionButton>
    </form>
  );
}

// Switches one order to the short reimbursement flow. Only offered while
// nothing has been bought yet, for orders the buyer paid for themselves.
function ConvertToReimbursement({ order: o }: { order: ShopOrderRow }) {
  return (
    <form action={convertOrderToReimbursement}>
      <input type="hidden" name="id" value={o.id} />
      <ActionButton
        variant="outline"
        size="sm"
        pendingLabel="Converting..."
        icon="send"
        confirm="Switch this order to the reimbursement flow? It skips the purchase, receipt and delivery info steps: you just pay the buyer back through HCB and paste the HCB link."
      >
        Convert to reimbursement
      </ActionButton>
    </form>
  );
}

// Puts a claimed order back in the New queue. Only shown before anything was
// bought: ordered/credited/shipped orders use cancel & refund or fulfillment.
function UnclaimButton({ order: o }: { order: ShopOrderRow }) {
  return (
    <form action={unclaimOrder}>
      <input type="hidden" name="id" value={o.id} />
      <ActionButton
        variant="outline"
        size="sm"
        pendingLabel="Unclaiming..."
        icon="member-remove"
        confirm={`Release order #${o.id} back to the unclaimed queue?${o.claimed_by ? ` It is currently claimed by ${o.claimed_by}.` : ""}`}
      >
        Unclaim
      </ActionButton>
    </form>
  );
}

// Reopens a finished order without undoing the payout or deleting the record
// of the first fulfillment. Owner-only (the action enforces it too). Kept out
// of the normal action flow on purpose: it is an after-the-fact correction,
// e.g. a grant that HCB cancelled and refunded.
export function UnfulfillControls({ order: o }: { order: ShopOrderRow }) {
  if (o.status !== "done" && o.status !== "shipped") return null;
  const reimbursement = isReimbursementOrder(o);
  const grantShaped = Boolean(o.is_grant || o.item_flow || o.is_reimbursement || o.item_category === "grants");
  return (
    <Details summary="Unfulfill and return it to the queue">
      <form action={unfulfillOrder} className="fw-order-action-form">
        <input type="hidden" name="id" value={o.id} />
        <Muted className="text-sm">
          {o.fulfillment_pixels_paid > 0
            ? `Puts this order back in its fulfiller's queue so it can be fulfilled again. The ${o.fulfillment_pixels_paid} px already paid are kept by the fulfiller, and this fulfillment stays on the order's history.`
            : "Puts this order back in its fulfiller's queue so it can be fulfilled again. This fulfillment stays on the order's history."}
        </Muted>
        <div className="fw-order-action-fields">
          <Field label="Why is this being unfulfilled?" hint="Required; shown in the order history" className="fw-order-action-field-wide">
            <Textarea
              name="reason"
              maxLength={300}
              rows={3}
              required
              placeholder="The grant was cancelled and refunded, so I'm buying the item directly instead."
            />
          </Field>
          {grantShaped && (
            <Field label="Fulfill it again as" className="fw-order-action-field-wide">
              <NativeSelect name="flow" defaultValue={reimbursement ? "reimbursement" : isGrantOrder(o) ? "grant" : "item"}>
                <option value="grant">A grant (send a new HCB grant)</option>
                <option value="item">A normal item purchase (HCB transaction, cost, delivery info)</option>
                <option value="reimbursement">A reimbursement (pay the buyer back through HCB)</option>
              </NativeSelect>
            </Field>
          )}
        </div>
        <div className="fw-order-action-buttons">
          <ActionButton variant="danger" pendingLabel="Reopening..." icon="back">
            Unfulfill order
          </ActionButton>
        </div>
      </form>
    </Details>
  );
}

export function OrderActions({
  order: o,
  mine,
  ownOrder,
  canManage,
}: {
  order: ShopOrderRow;
  mine: boolean;
  ownOrder: boolean;
  canManage: boolean;
}) {
  // Reassign, cancel/refund and the final "mark done" stay owner-only:
  // fulfillers can work a claimed order but not override or refund one. Cancel
  // is offered until the order ships, claimed or not (cancelOrder in
  // app/actions.ts enforces the same rule server-side).
  const claimed = o.status === "claimed" || o.status === "ordered" || o.status === "credited";
  const cancelForm =
    canManage && (o.status === "pending" || claimed) ? (
      <form action={cancelOrder}>
        <input type="hidden" name="id" value={o.id} />
        <ActionButton
          variant="danger"
          pendingLabel="Refunding..."
          confirm={
            claimed
              ? `${o.claimed_by || "A fulfiller"} already claimed this order${o.status === "credited" ? " and it is already paid" : ""}. Cancel it anyway and refund ${o.price} pixels to ${o.player_name}?`
              : `Cancel this order and refund ${o.price} pixels to ${o.player_name}?`
          }
        >
          Cancel &amp; refund
        </ActionButton>
      </form>
    ) : null;

  // Fulfilled is terminal. shipped is a legacy terminal state from the old
  // item pipeline (delivery info already sent, payout already paid): nothing left
  // here, though owners can correct the record from the edit panel.
  if (o.status === "done" || o.status === "shipped") return null;

  // Claimed by someone else: offer to take it over rather than acting on their queue.
  if (!mine && o.status !== "pending") {
    if (!canManage) return null;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Muted className="w-full text-sm">
          Claimed by <b>{o.claimed_by || "another fulfiller"}</b>
          {o.status === "credited" ? ", already paid" : ""}.
        </Muted>
        <form action={reassignOrder}>
          <input type="hidden" name="id" value={o.id} />
          <ActionButton variant="outline" pendingLabel="Taking over..." icon="member-add">
            Reassign to me
          </ActionButton>
        </form>
        {o.status === "claimed" && <UnclaimButton order={o} />}
        {cancelForm}
      </div>
    );
  }

  if (o.status === "pending") {
    // claimOrder refuses a fulfiller's own order server-side too.
    if (ownOrder) {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Muted className="text-sm">This is your own order, so someone else has to fulfill it.</Muted>
          {cancelForm}
        </div>
      );
    }
    return (
      <div className="flex flex-wrap items-end gap-2">
        <form action={claimOrder}>
          <input type="hidden" name="id" value={o.id} />
          <ActionButton pendingLabel="Claiming..." icon="member-add">
            {isGrantOrder(o) ? "Claim grant" : isReimbursementOrder(o) ? "Claim reimbursement" : "Claim order"}
          </ActionButton>
        </form>
        {!isGrantOrder(o) && !isReimbursementOrder(o) && <ConvertToGrant order={o} />}
        {!isGrantOrder(o) && !isReimbursementOrder(o) && <ConvertToReimbursement order={o} />}
        {cancelForm}
      </div>
    );
  }

  // Grant flow: one form, then the order is done. No purchase, receipt or
  // delivery info, the buyer gets an HCB grant invite by email.
  if (o.status === "claimed" && isGrantOrder(o)) {
    return (
      <div className="fw-order-action-stack">
        <Muted className="text-sm">
          Send the HCB grant to the buyer&apos;s email, then paste the grant link here. The buyer is DM&apos;d to check their email.
        </Muted>
        <form action={sendGrant} className="fw-order-action-form">
          <input type="hidden" name="id" value={o.id} />
          <div className="fw-order-action-fields">
            <Field label="HCB grant link" hint="The grant you just sent" className="fw-order-action-field-wide">
              <Input name="grantLink" type="url" maxLength={300} required placeholder="https://hcb.hackclub.com/grants/..." />
            </Field>
            <Field label="Amount ($)">
              <Input name="actualCostUsd" type="number" min="0" step="0.01" required defaultValue={orderBudgetUsd(o)} />
            </Field>
          </div>
          <div className="fw-order-action-buttons">
            <ActionButton pendingLabel="Sending..." icon="send">
              Grant sent
            </ActionButton>
          </div>
        </form>
        <div className="flex flex-wrap items-center gap-2">
          <UnclaimButton order={o} />
          {cancelForm}
        </div>
      </div>
    );
  }

  // Reimbursement flow: one form, then the order is done. Nothing to buy or
  // ship, the fulfiller pays the buyer back through HCB.
  if (o.status === "claimed" && isReimbursementOrder(o)) {
    return (
      <div className="fw-order-action-stack">
        <Muted className="text-sm">
          Pay the buyer back through HCB, then paste the HCB link here. The buyer is DM&apos;d that they were reimbursed.
        </Muted>
        <form action={sendReimbursement} className="fw-order-action-form">
          <input type="hidden" name="id" value={o.id} />
          <div className="fw-order-action-fields">
            <Field label="HCB link" hint="The reimbursement you just sent" className="fw-order-action-field-wide">
              <Input name="hcbLink" type="url" maxLength={300} required placeholder="https://hcb.hackclub.com/..." />
            </Field>
            <Field label="Amount ($)" hint="What the buyer was paid back">
              <Input name="actualCostUsd" type="number" min="0" step="0.01" required defaultValue={orderBudgetUsd(o)} />
            </Field>
          </div>
          <div className="fw-order-action-buttons">
            <ActionButton pendingLabel="Sending..." icon="send">
              Reimbursement sent
            </ActionButton>
          </div>
        </form>
        <div className="flex flex-wrap items-center gap-2">
          <UnclaimButton order={o} />
          {cancelForm}
        </div>
      </div>
    );
  }

  // Claimed items, and legacy ordered/credited orders, use the one terminal
  // fulfillment form: HCB transaction + real cost, delivery info optional. Saving it
  // closes the order and pays the fulfiller; there is no separate done click.
  return (
    <div className="fw-order-action-stack">
      <form action={fulfillOrder} className="fw-order-action-form">
        <input type="hidden" name="id" value={o.id} />
        <div className="fw-order-action-fields">
          <Field label="HCB link" hint="The transaction or grant this was paid from">
            <Input
              name="hcbLink"
              type="url"
              maxLength={300}
              required
              defaultValue={o.hcb_link}
              placeholder="https://hcb.hackclub.com/..."
            />
          </Field>
          <Field label="Actual cost ($)">
            <Input
              name="actualCostUsd"
              type="number"
              min="0"
              step="0.01"
              required
              defaultValue={o.actual_cost_usd !== null ? Number(o.actual_cost_usd) : undefined}
              placeholder={orderBudgetUsd(o)}
            />
          </Field>
          <Field label="Delivery info" hint="Optional; delivery details, DM'd to the buyer when provided" className="fw-order-action-field-wide">
            <Input name="tracking" maxLength={120} defaultValue={o.tracking} placeholder="ETA or delivery notes (optional)" />
          </Field>
          <Field label="Bought from" hint="Optional, saved onto the item" className="fw-order-action-field-wide">
            <Input
              name="sourceUrl"
              type="url"
              maxLength={500}
              defaultValue={o.item_source_url ?? ""}
              placeholder="https://..."
            />
          </Field>
        </div>
        <div className="fw-order-action-buttons">
          <ActionButton pendingLabel="Fulfilling..." icon="checkmark">
            Fulfill order
          </ActionButton>
        </div>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        {o.status === "claimed" && <UnclaimButton order={o} />}
        {cancelForm}
      </div>
    </div>
  );
}
