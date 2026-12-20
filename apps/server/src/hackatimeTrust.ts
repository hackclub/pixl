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
// blocks login, HTTP writes (http/requireAuth -> enforceActiveBans), new
// WebSocket connections and kicks connected ones (sweepBans).
//
// On top of the ban, any open order is cancelled through the same SQL RPCs
// the dashboard's cancelOrder action uses (so pixels are refunded and stock
// restored atomically), and the player gets an in-app notification + Slack DM.

export const AUTO_TRUST_ACTOR = "Auto-mod (Hackatime red trust)";
export const AUTO_TRUST_BAN_REASON = "Hackatime trust factor is red (fraud flag).";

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
  fetchTrust?: (slackId: string) => Promise<HackatimeTrust | null>;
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
  /** True when another sweep (or replica) held the lock. */
  skipped?: true;
}

type NotifyDm = (slackId: string, text: string) => Promise<boolean>;

interface EnforcementOutcome {
  newBan: boolean;
  cancelledCount: number;
  totalRefunded: number;
  dmText: string | null;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

// Record one trust result and, for red, apply the ban/order/notification side
// effects in a single transaction. Per-player advisory lock plus `for update`
// row locks make duplicate sweeps (mesh replicas, retries) idempotent: the
// second one sees the ban and cancelled orders and writes nothing.
async function recordTrustAndEnforce(
  userId: string,
  trust: HackatimeTrust,
): Promise<EnforcementOutcome | null> {
  return sql.begin(async (tx: TransactionSql) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`hackatime_trust:${userId}`}))`;

    await tx`
      insert into hackatime_trust (user_id, trust_level, checked_at)
      values (${userId}, ${trust.level}, now())
      on conflict (user_id) do update
        set trust_level = excluded.trust_level, checked_at = now()
    `;

    if (!isRedHackatimeTrustLevel(trust.level)) return null;

    const activeBans = await tx<{ id: number }[]>`
      select id from bans
      where user_id = ${userId}
        and lifted_at is null
        and (expires_at is null or expires_at > now())
      limit 1
    `;
    const newBan = activeBans.length === 0;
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

    // Only stay in-flight, unshipped states are cancellable. Lock the rows so
    // a concurrent dashboard cancel can't race us into a second notification.
    const orders = await tx<{ id: number; status: string; item_name: string }[]>`
      select id, status, item_name
      from shop_orders
      where user_id = ${userId}
        and status in ('pending', 'claimed', 'ordered', 'credited')
      order by id asc
      for update
    `;

    const cancelled: { id: number; itemName: string; refunded: number }[] = [];
    for (const order of orders) {
      const id = Number(order.id);
      const status = String(order.status);
      const itemName = String(order.item_name ?? "");
      const refundRows =
        status === "pending"
          ? await tx`select cancel_shop_order(${id}, ${AUTO_TRUST_ACTOR}) as refunded`
          : await tx`select cancel_claimed_shop_order(${id}, ${AUTO_TRUST_ACTOR}) as refunded`;
      const refunded = Number(
        (refundRows[0] as { refunded?: unknown } | undefined)?.refunded ?? 0,
      );
      cancelled.push({ id, itemName, refunded });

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

    const cancelledCount = cancelled.length;
    const totalRefunded = cancelled.reduce((sum, order) => sum + order.refunded, 0);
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
  const fetchTrust = deps.fetchTrust ?? ((slackId: string) => fetchHackatimeTrust(slackId));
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
  };
  const seen = new Set<string>();

  while (Date.now() - startedAt < budgetMs) {
    const candidates = await sql<{ id: string; slack_id: string }[]>`
      select u.id::text as id, u.slack_id
      from users u
      left join hackatime_trust t on t.user_id = u.id
      where u.slack_id is not null and btrim(u.slack_id) <> ''
        and (t.user_id is null or t.checked_at < ${cutoff})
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
        trust = await fetchTrust(slackId);
      } catch {
        trust = null;
      }

      if (!trust) {
        try {
          // Keep any previously cached level, but record the attempt so a
          // flaky lookup doesn't get retried on every sweep forever.
          await sql`
            insert into hackatime_trust (user_id, trust_level, checked_at)
            values (${candidate.id}, '', now())
            on conflict (user_id) do update set checked_at = now()
          `;
          result.checked++;
        } catch (e) {
          result.failed++;
          console.error(
            "[hackatime-trust] failed to record lookup error",
            (e as Error)?.message ?? e,
          );
        }
        return;
      }

      try {
        const outcome = await recordTrustAndEnforce(candidate.id, trust);
        result.checked++;
        if (!outcome) return;
        if (outcome.newBan) result.banned++;
        result.ordersCancelled += outcome.cancelledCount;

        audit({
          actorType: "service",
          actorId: "auto-mod",
          action: outcome.newBan ? "moderation.auto_ban" : "moderation.auto_cancel_orders",
          target: `user:${candidate.id}`,
          result: "ok",
          meta: {
            source: "hackatime_trust",
            trust_level: trust.level,
            orders_cancelled: outcome.cancelledCount,
            refunded_px: outcome.totalRefunded,
          },
        });

        if (outcome.newBan || outcome.cancelledCount > 0) {
          console.log(
            `[hackatime-trust] ${candidate.id}: ${outcome.newBan ? "auto-banned" : "enforced red trust"}, cancelled ${outcome.cancelledCount} order(s), refunded ${outcome.totalRefunded} px`,
          );
        }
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
      return { checked: 0, failed: 0, banned: 0, ordersCancelled: 0, skipped: true };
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
        if (result.banned > 0 || result.ordersCancelled > 0) {
          console.log(
            `[hackatime-trust] swept ${result.checked}: banned ${result.banned}, cancelled ${result.ordersCancelled} order(s)`,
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
