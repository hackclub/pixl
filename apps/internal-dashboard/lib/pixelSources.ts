// Groups pixel_transactions reasons into the handful of places a player's
// pixels actually come from. The player page shows the net per source so an
// operator can answer "where did this balance come from?" without reading the
// whole ledger.
export type PixelSourceKey =
  | "projects"
  | "reviewer"
  | "fulfillment"
  | "referrals"
  | "operations"
  | "bounties"
  | "staff"
  | "transfers"
  | "shop"
  | "village"
  | "other";

interface SourceDef {
  key: Exclude<PixelSourceKey, "other">;
  label: string;
  reasons: string[];
}

// Order is only a tiebreaker; the summary sorts by absolute net first.
const SOURCES: SourceDef[] = [
  { key: "projects", label: "Project payouts", reasons: ["project_approved", "review_reverted"] },
  {
    key: "reviewer",
    label: "Reviewer payouts",
    reasons: ["review_payout", "review_payout_backfill", "review_payout_voided", "review_payout_cut"],
  },
  { key: "fulfillment", label: "Fulfillment payouts", reasons: ["fulfillment_payout"] },
  { key: "referrals", label: "Referral rewards", reasons: ["referral_reward", "referral_milestone", "referral_reward_reverted"] },
  { key: "operations", label: "Blackout top-ups", reasons: ["operation_blackout", "operation_blackout_reverted"] },
  { key: "bounties", label: "Bounties", reasons: ["bounty"] },
  { key: "staff", label: "Staff adjustments", reasons: ["manual_grant", "manual_deduction"] },
  { key: "transfers", label: "Transfers", reasons: ["transfer_in", "transfer_out"] },
  { key: "shop", label: "Shop & refunds", reasons: ["shop_purchase", "shop_refund"] },
  { key: "village", label: "Village upgrades", reasons: ["village_upgrade"] },
];

// Human labels for the raw pixel_transactions.reason values. Shared with the
// /pixels log so both views describe a movement the same way.
export const PIXEL_REASON_LABEL: Record<string, string> = {
  project_approved: "Project approved",
  review_reverted: "Verdict reverted",
  review_payout: "Review payout",
  review_payout_backfill: "Review payout backfill",
  review_payout_voided: "Review payout voided",
  review_payout_cut: "Review payout cut",
  fulfillment_payout: "Fulfillment payout",
  manual_grant: "Manual grant",
  manual_deduction: "Manual deduction",
  transfer_in: "Transfer received",
  transfer_out: "Transfer sent",
  operation_blackout: "Operation Blackout",
  operation_blackout_reverted: "Blackout reverted",
  referral_reward: "Referral reward",
  referral_milestone: "Referral milestone",
  referral_reward_reverted: "Referral reward reverted",
  bounty: "Bounty",
  shop_purchase: "Shop purchase",
  shop_refund: "Shop refund",
  village_upgrade: "Village upgrade",
};

export interface PixelSourceTotal {
  key: PixelSourceKey;
  label: string;
  amount: number;
  count: number;
}

export interface PixelSourceRow {
  reason: string;
  amount: number | string;
  count?: number | string;
}

export function summarizePixelSources(rows: PixelSourceRow[]): PixelSourceTotal[] {
  const byReason = new Map<string, { amount: number; count: number }>();
  for (const row of rows) {
    const amount = Number(row.amount) || 0;
    const count = Number(row.count ?? 1) || 0;
    const current = byReason.get(row.reason) ?? { amount: 0, count: 0 };
    current.amount += amount;
    current.count += count;
    byReason.set(row.reason, current);
  }

  const out: PixelSourceTotal[] = [];
  const used = new Set<string>();
  for (const source of SOURCES) {
    let amount = 0;
    let count = 0;
    for (const reason of source.reasons) {
      const row = byReason.get(reason);
      if (!row) continue;
      amount += row.amount;
      count += row.count;
      used.add(reason);
    }
    if (count > 0) out.push({ key: source.key, label: source.label, amount, count });
  }

  let otherAmount = 0;
  let otherCount = 0;
  for (const [reason, row] of byReason) {
    if (used.has(reason)) continue;
    otherAmount += row.amount;
    otherCount += row.count;
  }
  if (otherCount > 0) out.push({ key: "other", label: "Other", amount: otherAmount, count: otherCount });

  return out.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}
