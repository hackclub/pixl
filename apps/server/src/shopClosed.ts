import { shopClosingDate } from "./config.generated.js";
import { parseSlackIds } from "./npsAccess.js";

/**
 * Whether the shop is closed to this buyer. After config.shopClosingDate nobody
 * can place an order, except the program owners: their Slack IDs are listed in
 * ADMIN_SLACK_IDS (comma separated), the same variable the internal dashboard
 * uses to decide who is an owner.
 */
export function shopClosedFor(
  slackId: string | undefined | null,
  now: Date = new Date(),
  ownerIds: Set<string> = parseSlackIds(process.env.ADMIN_SLACK_IDS),
  closesAt: Date = shopClosingDate,
): boolean {
  if (now < closesAt) return false;
  return !(slackId && ownerIds.has(slackId));
}
