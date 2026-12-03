// Presentation metadata for mod_actions. The database stores a raw action key
// (project_approved, order_reserved, ...) and an actor. The player page turns
// those into a readable badge so review, fulfillment, money and staff activity
// do not all blur into the same grey list.
import type { Tone } from "@/app/_ui/ui";

export type ActivityCategory = "review" | "orders" | "pixels" | "staff" | "system";

export const ACTIVITY_FILTERS = ["all", "review", "orders", "pixels", "staff", "system"] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

export const ACTIVITY_FILTER_LABEL: Record<ActivityFilter, string> = {
  all: "All",
  review: "Review",
  orders: "Orders",
  pixels: "Pixels",
  staff: "Staff",
  system: "System",
};

const CATEGORY_TONE: Record<ActivityCategory, Tone> = {
  review: "cyan",
  orders: "purple",
  pixels: "success",
  staff: "neutral",
  system: "info",
};

interface ActionMeta {
  label: string;
  category: ActivityCategory;
  // Serious actions keep a stronger colour than their category default.
  tone?: Tone;
}

const ACTION_META: Record<string, ActionMeta> = {
  // Project review
  project_first_pass: { label: "First-pass review", category: "review" },
  project_needs_changes: { label: "Changes requested", category: "review", tone: "warning" },
  project_approved: { label: "Project approved", category: "review" },
  review_reverted: { label: "Verdict reverted", category: "review", tone: "warning" },
  project_level_changed: { label: "Level changed", category: "review" },
  journal_hours_set: { label: "Journal hours changed", category: "review" },
  project_hours_deflated: { label: "Hours reduced", category: "review", tone: "warning" },
  project_hours_raised: { label: "Hours raised", category: "review" },
  project_hours_extended: { label: "Hours window extended", category: "review" },
  project_sent_to_first_pass: { label: "Sent to first pass", category: "review" },
  project_unshipped: { label: "Sent back to draft", category: "review" },
  project_edited: { label: "Submission edited", category: "review" },
  project_rejected: { label: "Project rejected", category: "review", tone: "danger" },
  project_unrejected: { label: "Rejection lifted", category: "review" },
  project_submission_extended: { label: "Submission extended", category: "review" },
  review_held: { label: "Review held", category: "review", tone: "warning" },
  review_hold_released: { label: "Review hold lifted", category: "review" },
  project_robert_submitted: { label: "Sent to Robert", category: "review" },
  project_robert_resent: { label: "Resent to Robert", category: "review" },
  project_robert_skipped: { label: "Robert review skipped", category: "review" },
  project_peak_marked: { label: "Marked as peak", category: "review" },
  project_peak_unmarked: { label: "Unmarked as peak", category: "review" },
  trial_reward_pending: { label: "Trial reward pending", category: "review" },
  funding_amount_changed: { label: "Funding amount changed", category: "review" },

  // Fulfillment
  order_reserved: { label: "Order claimed", category: "orders" },
  order_unclaimed: { label: "Order released", category: "orders" },
  order_flagged: { label: "Order flagged", category: "orders", tone: "warning" },
  order_flag_cleared: { label: "Order flag cleared", category: "orders" },
  order_fulfilled: { label: "Order fulfilled", category: "orders" },
  order_converted_to_grant: { label: "Order converted to grant", category: "orders" },
  order_converted_to_reimbursement: { label: "Order converted to reimbursement", category: "orders" },
  order_converted_to_item: { label: "Order converted to item", category: "orders" },
  order_reassigned: { label: "Order reassigned", category: "orders" },
  order_cancelled: { label: "Order cancelled", category: "orders", tone: "danger" },
  order_unfulfilled: { label: "Order reopened", category: "orders", tone: "warning" },
  order_info_corrected: { label: "Order details corrected", category: "orders" },
  grant_sent: { label: "Grant sent", category: "orders" },
  reimbursement_sent: { label: "Reimbursement sent", category: "orders" },
  ledger_refresh_failed: { label: "Funding ledger refresh failed", category: "orders", tone: "danger" },

  // Pixels and payouts
  pixels_granted: { label: "Pixels granted", category: "pixels" },
  pixels_deducted: { label: "Pixels deducted", category: "pixels", tone: "warning" },
  pixels_transferred_in: { label: "Pixels received", category: "pixels" },
  pixels_transferred_out: { label: "Pixels sent", category: "pixels", tone: "warning" },
  review_payout_removed: { label: "Review payout removed", category: "pixels", tone: "danger" },
  blackout_paid: { label: "Blackout payout", category: "pixels" },
  blackout_settle_failed: { label: "Blackout payout failed", category: "pixels", tone: "danger" },
  bounty_awarded: { label: "Bounty awarded", category: "pixels" },
  funding_deducted: { label: "Hardware funding withheld", category: "pixels" },

  // Staff / moderation
  warn: { label: "Warning", category: "staff", tone: "warning" },
  notify: { label: "Notification", category: "staff" },
  ban: { label: "Ban", category: "staff", tone: "danger" },
  unban: { label: "Ban lifted", category: "staff" },
  ban_rejected: { label: "Ban proposal rejected", category: "staff" },
  project_banned: { label: "Project banned", category: "staff", tone: "danger" },
  project_unbanned: { label: "Project unbanned", category: "staff" },
  idea_banned: { label: "Idea removed", category: "staff", tone: "danger" },
  idea_unbanned: { label: "Idea restored", category: "staff" },
  edit_info: { label: "Player info edited", category: "staff" },
  reset_position: { label: "Position reset", category: "staff" },
  personal_item_created: { label: "Personal item created", category: "staff" },
  personal_item_activated: { label: "Personal item activated", category: "staff" },
  personal_item_hidden: { label: "Personal item hidden", category: "staff" },
  personal_item_deleted: { label: "Personal item deleted", category: "staff" },
  project_archived: { label: "Project archived", category: "staff" },
  project_unarchived: { label: "Project unarchived", category: "staff" },

  // Automated
  ai_precheck_sent_back: { label: "AI precheck sent back", category: "system" },
  double_dip_flag: { label: "Double-dip flag", category: "system" },
};

export interface ModActionDisplay {
  label: string;
  category: ActivityCategory;
  tone: Tone;
  system: boolean;
}

function humanize(action: string): string {
  const words = action.replace(/_/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Action";
}

export function modActionDisplay(action: string, actor: string): ModActionDisplay {
  const system = actor.trim().toLowerCase() === "system";
  const meta = ACTION_META[action] ?? { label: humanize(action), category: "staff" as const };
  const category: ActivityCategory = system ? "system" : meta.category;
  return {
    label: meta.label,
    category,
    tone: system ? CATEGORY_TONE.system : (meta.tone ?? CATEGORY_TONE[category]),
    system,
  };
}

export function parseActivityFilter(value: string | undefined): ActivityFilter {
  return ACTIVITY_FILTERS.includes(value as ActivityFilter) ? (value as ActivityFilter) : "all";
}
