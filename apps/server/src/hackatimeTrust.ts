import type { TransactionSql } from "postgres";
import { sql } from "./db/pgCompat.js";
import { audit } from "./audit.js";
import {
  fetchHackatimeTrust,
  isRedHackatimeTrustLevel,
  type HackatimeTrust,
} from "./hackatime/api.js";
import { sendModerationDm } from "./moderation.js";

// Automatic enforcement of Hackatime's red trust flag (fraud conviction).
// Treating a red player like a banned player reuses the one system every
// surface already checks: a normal active row in `bans`, inserted here. That
// blocks login, HTTP writes (http/requireSession -> enforceActiveBans), new
// WebSocket connections and kicks connected ones (sweepBans).
//
// Pending orders can be refunded automatically. Orders already in fulfillment
// may have external spend, so staff reconcile them from the flagged queue.

export const AUTO_TRUST_ACTOR = "Auto-mod (Hackatime red trust)";
export const AUTO_TRUST_BAN_REASON = "Hackatime trust factor is red (fraud flag).";
const ORDER_REVIEW_NOTE = "Hackatime red trust. Check for any purchase or grant already sent before cancelling or proceeding.";

// Hackatime's trust factor changes rarely, so re-check each player every 2h.
// A fetch failure keeps the previous cached level and retries on the next
// sweep after this interval too.
export const HACKATIME_TRUST_RECHECK_MS = 2 * 60 * 60_000;
export const HACKATIME_TRUST_SWEEP_INTERVAL_MS = 5 * 60_000;
const SWEEP_PAGE_SIZE = 100;
const SWEEP_CONCURRENCY = 4;
const SWEEP_BUDGET_MS = 60_000;
const SWEEP_LOCK_KEY = "pixl:hackatime-trust-sweep";

export interface HackatimeTrustSweepDeps {
  fetchTrust?: (slackId: string, token: string | null) => Promise<HackatimeTrust | null>;
  notifyDm?: (slackId: string, text: string) => Promise<boolean>;
  pageSize?: number;
  concurrency?: number;
  budgetMs?: number;
  recheckMs?: number;
  now?: () => number;
}

export interface HackatimeTrustSweepResult {
  /** Players examined this sweep (including failed Hackatime lookups). */
  checked: number;
  /** Candidates whose result could not be recorded due to a DB error. */
  failed: number;
  banned: number;
  ordersCancelled: number;
  ordersFlagged: number;
  /** True when another sweep (or replica) held the lock. */
  skipped?: true;
}

type NotifyDm = (slackId: string, text: string) => Promise<boolean>;

interface EnforcementOutcome {
  newBan: boolean;
  cancelledCount: number;
  totalRefunded: number;
  flaggedCount: number;
  dmText: string | null;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

interface TrustCandidate {
  id: string;
  slack_id: string;
  hackatime_token: string | null;
}

// Serialize the cache update, ban and order changes. Lock orders before the
// player row, matching the refund RPC's order-to-player lock order.
async function recordTrustAndEnforce(
  candidate: TrustCandidate,
  slackId: string,
  trust: HackatimeTrust | null,
): Promise<EnforcementOutcome | null> {
  const { id: userId } = candidate;
  const red = isRedHackatimeTrustLevel(trust?.level);
  return sql.begin(async (tx: TransactionSql) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`hackatime_trust:${userId}`}))`;
    const orders = red ? await tx<{ id: string; item_name: string; can_refund: boolean }[]>`
      select id::text as id, item_name,
        (status = 'pending' and coalesce(hcb_link, '') = '' and actual_cost_usd is null
          and ordered_at is null and credited_at is null
          and position(${ORDER_REVIEW_NOTE} in flag_note) = 0) as can_refund
      from shop_orders
      where user_id = ${userId} and status in ('pending', 'claimed', 'ordered', 'credited')
      order by shop_orders.id
      for update
    ` : [];

    // HCA login or a reconnect could have changed the binding during the lookup.
    const [player] = await tx`
      select id from users
      where id = ${userId}
        and btrim(slack_id) = ${slackId}
        and hackatime_token is not distinct from ${candidate.hackatime_token}
      for no key update
    `;
    if (!player) return null;

    // Failed lookups preserve trust only for the same Slack identity; they
    // must not clear a continuous red period or invalidate an appeal.
    await tx`
      insert into hackatime_trust (user_id, slack_id, trust_level, checked_at, red_since)
      values (${userId}, ${slackId}, ${trust?.level ?? ""}, now(), case when ${red} then now() end)
      on conflict (user_id) do update set
        slack_id = excluded.slack_id,
        trust_level = case
          when ${trust === null} and hackatime_trust.slack_id = excluded.slack_id
            then hackatime_trust.trust_level
          else excluded.trust_level
        end,
        checked_at = excluded.checked_at,
        red_since = case
          when hackatime_trust.slack_id = excluded.slack_id and (${red} or ${trust === null})
            then coalesce(hackatime_trust.red_since, excluded.red_since)
          else excluded.red_since
        end
    `;
    if (!red) return null;

    const bans = await tx<{ lifted_at: Date | null }[]>`
      select b.lifted_at from bans b
      join hackatime_trust t on t.user_id = b.user_id
      where b.user_id = ${userId} and (
        (b.lifted_at is null and (b.expires_at is null or b.expires_at > now()))
        or (b.banned_by = ${AUTO_TRUST_ACTOR} and b.lifted_at >= t.red_since)
      )
      for no key update of b
    `;
    if (bans.some((ban) => ban.lifted_at !== null)) return null;

    const newBan = bans.length === 0;
    if (newBan) {
      await tx`
        insert into bans (user_id, reason, banned_by)
        values (${userId}, ${AUTO_TRUST_BAN_REASON}, ${AUTO_TRUST_ACTOR})
      `;
      await tx`
        insert into mod_actions (user_id, action, detail, actor)
        values (${userId}, 'ban', ${`permanent , ${AUTO_TRUST_BAN_REASON}`}, ${AUTO_TRUST_ACTOR})
      `;
    }

    let cancelledCount = 0;
    let totalRefunded = 0;
    let flaggedCount = 0;
    for (const { id, item_name: itemName, can_refund: canRefund } of orders) {
      if (!canRefund) {
        const flagged = await tx`
          update shop_orders
          set flagged_at = coalesce(flagged_at, now()),
              flagged_by = case when flagged_at is null then ${AUTO_TRUST_ACTOR} else flagged_by end,
              flag_note = concat_ws(' ', ${ORDER_REVIEW_NOTE}::text, nullif(flag_note, ''))
          where id = ${id} and position(${ORDER_REVIEW_NOTE} in flag_note) = 0
          returning id
        `;
        if (flagged.length > 0) {
          flaggedCount++;
          await tx`
            insert into mod_actions (user_id, action, detail, actor)
            values (${userId}, 'order_flagged', ${`order #${id} "${itemName}": ${ORDER_REVIEW_NOTE}`}, ${AUTO_TRUST_ACTOR})
          `;
        }
        continue;
      }

      const [refund] = await tx<{ refunded: number }[]>`
        select cancel_shop_order(${id}::bigint, ${AUTO_TRUST_ACTOR}) as refunded
      `;
      const refunded = refund.refunded;
      cancelledCount++;
      totalRefunded += refunded;

      await tx`
        insert into notifications (user_id, title, body)
        values (
          ${userId},
          'Order cancelled',
          ${`Your "${itemName}" order was cancelled and ${plural(refunded, "pixel")} refunded.`}
        )
      `;
      await tx`
        insert into mod_actions (user_id, action, detail, actor)
        values (
          ${userId},
          'order_cancelled',
          ${`order #${id} "${itemName}": refunded ${refunded} px , ${AUTO_TRUST_ACTOR}`},
          ${AUTO_TRUST_ACTOR}
        )
      `;
    }

    const orderSummary =
      cancelledCount > 0
        ? `${cancelledCount === 1 ? "Your open order was" : `Your ${cancelledCount} open orders were`} cancelled and ${plural(totalRefunded, "pixel")} refunded.`
        : null;

    let dmText: string | null = null;
    let notificationTitle: string | null = null;
    let notificationBody: string | null = null;

    if (newBan) {
      const lines = [
        "You've been permanently banned from Pixl.",
        `Reason: ${AUTO_TRUST_BAN_REASON}`,
      ];
      if (orderSummary) lines.push(orderSummary);
      lines.push("If you believe this is a mistake, reach out to the Pixl team.");
      dmText = lines.join("\n\n");
      notificationTitle = "Banned from Pixl";
      notificationBody = dmText;
    } else if (orderSummary) {
      dmText = `${orderSummary} This is because your Hackatime trust factor is red.`;
      notificationTitle = "Orders cancelled";
      notificationBody = dmText;
    }

    if (notificationTitle && notificationBody) {
      await tx`
        insert into notifications (user_id, title, body)
        values (${userId}, ${notificationTitle}, ${notificationBody})
      `;
    }

    return {
      newBan,
      cancelledCount,
      totalRefunded,
      flaggedCount,
      dmText,
    };
  });
}

async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const workers = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const i = index++;
        if (i >= items.length) return;
        await fn(items[i]);
      }
    }),
  );
}

async function runSweep(deps: HackatimeTrustSweepDeps): Promise<HackatimeTrustSweepResult> {
  const fetchTrust = deps.fetchTrust ?? fetchHackatimeTrust;
  const notifyDm: NotifyDm =
    deps.notifyDm ?? ((slackId: string, text: string) => sendModerationDm(slackId, text));
  const pageSize = Math.max(1, deps.pageSize ?? SWEEP_PAGE_SIZE);
  const concurrency = Math.max(1, deps.concurrency ?? SWEEP_CONCURRENCY);
  const budgetMs = Math.max(0, deps.budgetMs ?? SWEEP_BUDGET_MS);
  const recheckMs = Math.max(0, deps.recheckMs ?? HACKATIME_TRUST_RECHECK_MS);
  const cutoff = new Date((deps.now?.() ?? Date.now()) - recheckMs).toISOString();
  const startedAt = Date.now();

  const result: HackatimeTrustSweepResult = {
    checked: 0,
    failed: 0,
    banned: 0,
    ordersCancelled: 0,
    ordersFlagged: 0,
  };
  const seen = new Set<string>();

  while (Date.now() - startedAt < budgetMs) {
    const candidates = await sql<TrustCandidate[]>`
      select u.id::text as id, u.slack_id, u.hackatime_token
      from users u
      left join hackatime_trust t on t.user_id = u.id
      where u.slack_id is not null and btrim(u.slack_id) <> ''
        and (t.slack_id is distinct from btrim(u.slack_id) or t.checked_at < ${cutoff})
      order by t.checked_at asc nulls first, u.id asc
      limit ${pageSize}
    `;
    const fresh = candidates.filter((candidate) => !seen.has(candidate.id));
    if (fresh.length === 0) break;
    for (const candidate of fresh) seen.add(candidate.id);

    await mapWithConcurrency(fresh, concurrency, async (candidate) => {
      if (Date.now() - startedAt >= budgetMs) return;
      const slackId = candidate.slack_id.trim();
      let trust: HackatimeTrust | null;
      try {
        trust = await fetchTrust(slackId, candidate.hackatime_token);
      } catch {
        trust = null;
      }

      try {
        const outcome = await recordTrustAndEnforce(candidate, slackId, trust);
        result.checked++;
        if (!outcome || !(outcome.newBan || outcome.cancelledCount || outcome.flaggedCount)) return;
        if (outcome.newBan) result.banned++;
        result.ordersCancelled += outcome.cancelledCount;
        result.ordersFlagged += outcome.flaggedCount;

        audit({
          actorType: "service",
          actorId: "auto-mod",
          action: outcome.newBan ? "moderation.auto_ban"
            : outcome.cancelledCount > 0 ? "moderation.auto_cancel_orders" : "moderation.auto_flag_orders",
          target: `user:${candidate.id}`,
          result: "ok",
          meta: {
            source: "hackatime_trust",
            trust_level: trust?.level,
            orders_cancelled: outcome.cancelledCount,
            orders_flagged: outcome.flaggedCount,
            refunded_px: outcome.totalRefunded,
          },
        });

        if (outcome.dmText) {
          const text = outcome.dmText;
          try {
            void Promise.resolve(notifyDm(slackId, text)).catch((e: unknown) => {
              console.error("[hackatime-trust] DM failed:", (e as Error)?.message ?? e);
            });
          } catch (e) {
            console.error("[hackatime-trust] DM failed:", (e as Error)?.message ?? e);
          }
        }
      } catch (e) {
        result.failed++;
        console.error(
          "[hackatime-trust] failed to enforce trust result",
          (e as Error)?.message ?? e,
        );
      }
    });
  }

  return result;
}

export async function sweepHackatimeTrust(
  deps: HackatimeTrustSweepDeps = {},
): Promise<HackatimeTrustSweepResult> {
  // One sweep across the whole mesh: a reserved connection holds a session
  // advisory lock for its duration. Inside, per-player transaction locks make
  // any overlap harmless too.
  const reserved = await sql.reserve();
  try {
    const [{ locked }] = await reserved<{ locked: boolean }[]>`
      select pg_try_advisory_lock(hashtext(${SWEEP_LOCK_KEY})) as locked
    `;
    if (!locked) {
      return { checked: 0, failed: 0, banned: 0, ordersCancelled: 0, ordersFlagged: 0, skipped: true };
    }
    try {
      return await runSweep(deps);
    } finally {
      await reserved`select pg_advisory_unlock(hashtext(${SWEEP_LOCK_KEY}))`.catch(
        (e: unknown) => {
          console.error("[hackatime-trust] failed to release sweep lock:", (e as Error)?.message ?? e);
        },
      );
    }
  } finally {
    reserved.release();
  }
}

export function startHackatimeTrustSweep(opts: { intervalMs?: number } = {}): void {
  const run = () => {
    void sweepHackatimeTrust()
      .then((result) => {
        if (result.skipped) return;
        if (result.banned || result.ordersCancelled || result.ordersFlagged) {
          console.log(
            `[hackatime-trust] swept ${result.checked}: banned ${result.banned}, cancelled ${result.ordersCancelled} order(s), flagged ${result.ordersFlagged} for review`,
          );
        }
      })
      .catch((e: unknown) => {
        console.error("[hackatime-trust] sweep failed:", (e as Error)?.message ?? e);
      });
  };
  run();
  setInterval(run, opts.intervalMs ?? HACKATIME_TRUST_SWEEP_INTERVAL_MS).unref();
}
