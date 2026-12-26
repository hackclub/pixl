import { sql } from "./pgCompat";
import type { NpsRow } from "./npsMath";

// Every NPS answer, newest first, with facts about the player's time in the
// program used to split the results, plus the display name and Slack ID of who
// answered. The only caller is the owner-only /nps page; never expose these to
// other roles.
//
// Every fact is counted as of the moment the player answered (<= r.created_at),
// so a project approved or an order shipped after the answer does not change
// what the answer is compared against. The exceptions are has_approved and
// approved_hours: projects have no approval timestamp, so those are as of now.
export async function listNpsRows(client: typeof sql = sql): Promise<NpsRow[]> {
  const rows = await client`
    -- Read through to_jsonb so the page still loads before migration 0254 is applied.
    SELECT r.id, to_jsonb(r)->>'dismissed_at' AS dismissed_at, jsonb_exists(to_jsonb(r), 'dismissed_at') AS can_dismiss, r.wave, r.score, r.reason, r.fix_text, r.ratings, r.created_at,
      u.display_name, u.slack_id, r.user_id,
      EXISTS (SELECT 1 FROM projects p WHERE p.user_id = r.user_id AND p.banned_at IS NULL
        AND coalesce(p.first_shipped_at, p.shipped_at) IS NOT NULL) AS shipped_now,
      EXISTS (SELECT 1 FROM bans b WHERE b.user_id = r.user_id AND b.lifted_at IS NULL
        AND (b.expires_at IS NULL OR b.expires_at > now())) AS banned_now,
      EXISTS (SELECT 1 FROM projects p WHERE p.user_id = r.user_id AND p.status = 'approved') AS has_approved,
      EXISTS (SELECT 1 FROM shop_orders o WHERE o.user_id = r.user_id AND o.status <> 'cancelled') AS has_order,
      (EXISTS (SELECT 1 FROM admins a WHERE a.slack_id = u.slack_id)
        OR EXISTS (SELECT 1 FROM fulfillers f WHERE f.slack_user_id = u.slack_id)
        OR EXISTS (SELECT 1 FROM helpers h WHERE h.slack_user_id = u.slack_id)) AS is_staff,
      EXTRACT(EPOCH FROM (r.created_at - u.created_at)) / 86400 AS tenure_days,
      pj.shipped, pj.approved_hours, pj.hackatime_hours,
      rv.avg_wait_hours, rv.waiting_now, rv.changes_requested,
      od.orders, od.avg_fulfil_days, od.open_orders,
      tk.tickets
    FROM nps_responses r
    JOIN users u ON u.id = r.user_id
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE coalesce(p.first_shipped_at, p.shipped_at) <= r.created_at)::int AS shipped,
        coalesce(sum(p.approved_hours) FILTER (WHERE p.status = 'approved'), 0)::float AS approved_hours,
        coalesce(sum(p.hackatime_seconds) FILTER (WHERE coalesce(p.first_shipped_at, p.shipped_at) <= r.created_at), 0)::float / 3600 AS hackatime_hours
      FROM projects p
      WHERE p.user_id = r.user_id AND (p.banned_at IS NULL OR p.banned_at > r.created_at)
    ) pj ON true
    LEFT JOIN LATERAL (
      -- Wait per project: first ship to its first verdict, both before the answer.
      SELECT avg(w.hours) FILTER (WHERE w.hours IS NOT NULL)::float AS avg_wait_hours,
        bool_or(w.hours IS NULL) AS waiting_now,
        bool_or(w.changes) AS changes_requested
      FROM (
        SELECT EXTRACT(EPOCH FROM (min(ra.created_at) - coalesce(p.first_shipped_at, p.shipped_at))) / 3600 AS hours,
          bool_or(ra.verdict = 'needs_changes') OR (p.rejected_at IS NOT NULL AND p.rejected_at <= r.created_at) AS changes
        FROM projects p
        LEFT JOIN review_audits ra ON ra.project_id = p.id
          AND ra.created_at <= r.created_at
          AND ra.created_at >= coalesce(p.first_shipped_at, p.shipped_at)
          AND ra.verdict IN ('approved', 'needs_changes', 'first_pass_approved')
        WHERE p.user_id = r.user_id AND (p.banned_at IS NULL OR p.banned_at > r.created_at)
          AND coalesce(p.first_shipped_at, p.shipped_at) <= r.created_at
        GROUP BY p.id, p.first_shipped_at, p.shipped_at, p.rejected_at
      ) w
    ) rv ON true
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS orders,
        avg(EXTRACT(EPOCH FROM (coalesce(o.fulfilled_at, o.done_at, o.shipped_at) - o.created_at)) / 86400)
          FILTER (WHERE o.status IN ('done', 'shipped') AND coalesce(o.fulfilled_at, o.done_at, o.shipped_at) <= r.created_at)::float AS avg_fulfil_days,
        count(*) FILTER (WHERE o.status NOT IN ('done', 'shipped')
          OR coalesce(o.fulfilled_at, o.done_at, o.shipped_at) > r.created_at)::int AS open_orders
      FROM shop_orders o
      WHERE o.user_id = r.user_id AND o.status <> 'cancelled' AND o.created_at <= r.created_at
    ) od ON true
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS tickets
      FROM tickets t
      WHERE t.opened_by_slack_id = u.slack_id AND t.created_at <= r.created_at
    ) tk ON true
    ORDER BY r.created_at DESC
    LIMIT 5000`;
  return rows.map((r) => {
    const raw = typeof r.ratings === "string" ? safeJson(r.ratings) : r.ratings;
    const ratings: Record<string, number> = {};
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === "number") ratings[k] = v;
    }
    return {
      id: Number(r.id),
      dismissed: r.dismissed_at != null,
      canDismiss: r.can_dismiss === true,
      wave: String(r.wave),
      score: Number(r.score),
      reason: String(r.reason ?? ""),
      fixText: String(r.fix_text ?? ""),
      ratings,
      createdAt: new Date(r.created_at as string).toISOString(),
      hasApproved: r.has_approved === true,
      hasOrder: r.has_order === true,
      isStaff: r.is_staff === true,
      name: r.display_name ? String(r.display_name) : undefined,
      slackId: r.slack_id ? String(r.slack_id) : undefined,
      playerId: String(r.user_id),
      shippedNow: r.shipped_now === true,
      bannedNow: r.banned_now === true,
      tenureDays: num(r.tenure_days),
      shipped: num(r.shipped) ?? 0,
      approvedHours: num(r.approved_hours) ?? 0,
      hackatimeHours: num(r.hackatime_hours) ?? 0,
      avgReviewWaitHours: num(r.avg_wait_hours),
      waitingOnReview: r.waiting_now === true,
      changesRequested: r.changes_requested === true,
      orders: num(r.orders) ?? 0,
      avgFulfilDays: num(r.avg_fulfil_days),
      openOrders: num(r.open_orders) ?? 0,
      tickets: num(r.tickets) ?? 0,
    };
  });
}

// Dismisses an answer (junk, obviously not meant) or brings it back. Returns
// false when there is no such answer or it is already in that state.
export async function setNpsDismissed(id: number, dismissed: boolean, by: string, client: typeof sql = sql): Promise<boolean> {
  const rows = dismissed
    ? await client`UPDATE nps_responses SET dismissed_at = now(), dismissed_by = ${by} WHERE id = ${id} AND dismissed_at IS NULL RETURNING id`
    : await client`UPDATE nps_responses SET dismissed_at = NULL, dismissed_by = NULL WHERE id = ${id} AND dismissed_at IS NOT NULL RETURNING id`;
  return rows.length > 0;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
