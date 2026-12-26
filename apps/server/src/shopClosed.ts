import { shopClosingDate } from "./config.generated.js";
import { parseSlackIds } from "./npsAccess.js";

/** A short, per-player extension: these Slack IDs may still buy until `until`. */
export type ShopExtension = { ids: Set<string>; until: Date | null };

/**
 * Reads the extension from env: SHOP_EXTENSION_SLACK_IDS (comma separated) and
 * SHOP_EXTENSION_UNTIL (ISO-8601, UTC). Without a valid date the extension is
 * ignored, so it can never stay open by accident.
 */
export function shopExtensionFromEnv(env: NodeJS.ProcessEnv = process.env): ShopExtension {
  const raw = (env.SHOP_EXTENSION_UNTIL ?? "").trim();
  const until = raw ? new Date(raw) : null;
  return {
    ids: parseSlackIds(env.SHOP_EXTENSION_SLACK_IDS),
    until: until && !Number.isNaN(until.getTime()) ? until : null,
  };
}

/**
 * Whether the shop is closed to this buyer. After config.shopClosingDate nobody
 * can place an order, except:
 * - the program owners, whose Slack IDs are listed in ADMIN_SLACK_IDS (comma
 *   separated), the same variable the internal dashboard uses;
 * - players on the extension list, until the extension date.
 */
export function shopClosedFor(
  slackId: string | undefined | null,
  now: Date = new Date(),
  ownerIds: Set<string> = parseSlackIds(process.env.ADMIN_SLACK_IDS),
  closesAt: Date = shopClosingDate,
  extension: ShopExtension = shopExtensionFromEnv(),
): boolean {
  if (now < closesAt) return false;
  if (!slackId) return true;
  if (ownerIds.has(slackId)) return false;
  if (extension.until && now < extension.until && extension.ids.has(slackId)) return false;
  return true;
}
