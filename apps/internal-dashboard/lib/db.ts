import { activeReviewClaim } from "./reviewClaimState";
import { projectNumber } from "./projectNumber";
import { earnedProjectHours, earnedCollaboratorHours, EARNED_PROJECT_STATUSES } from "./earnedProject";
import { retryProjectPixelCredit } from "./pixelCreditRetry";
import { pickStyleExamples, type StyleCandidate, type StyleExample } from "./styleExamples";
import { queueWaitStartMs, type QueueWaitInput } from "./queueWait";
import { DEFAULT_STAFF_SETTINGS, parseStaffSettings, type StaffSettings } from "./staffSettings";
import { cache } from "react";
import { randomBytes } from "node:crypto";
import { decryptPII } from "./crypto";
import { reForHours, reForProject } from "@/app/_generated/config";
import { parseAuditNote } from "./auditNote";
import { FUNDING_ORDER_PREFIX } from "./eligibility/policy";
import { isGrantOrder } from "./fulfillmentGrant";
import { foldOrderCounts, type OrderCounts } from "./fulfillmentView";
import { slackIdFromActorName } from "./reviewAccess";
import { PRECHECK_HIDE_MS, isPrecheckRunning } from "./precheck";
import { lockedForViewer, openableQueueIds, type AssignmentFields } from "./reviewAssignment";

// Orchard Postgres over DATABASE_URL. pgCompat connects lazily, so this module
// stays importable while Next prerenders static pages (e.g. /_not-found)
// where env vars may be absent.
export { db } from "./pgCompat";
import { db, sql } from "./pgCompat";
import { PUBLIC_USER_COLUMNS, publicOwnerLabel } from "./publicLabels";
import { searchShopOrders, type OrderSearchOptions } from "./shopOrderSearch";
import { hasDbFilters } from "./fulfillmentFilters";

export interface UserRow {
  id: string;
  oauth_provider: string;
  oauth_id: string;
  display_name: string;
  // Real name from Hack Club OAuth. This is what the dashboard shows , the
  // in-game display_name can drift from it. Empty for players who haven't logged
  // in since real_name was added; call playerLabel() to fall back gracefully.
  real_name: string;
  first_name: string;
  last_name: string;
  email: string | null;
  avatar_url: string | null;
  skin: string;
  slack_id: string | null;
  pixels: number;
  created_at: string;
  // YSWS Unified Database fields , filled in by the player via /account in
  // apps/game/web, not backfillable. birthday drives the "turns 19 mid-review"
  // age-eligibility flag on the review page.
  birthday: string | null;
  address_line1: string;
  address_line2: string;
  address_city: string;
  address_state: string;
  address_country: string;
  address_postal: string;
}

// The name to show for a player in the dashboard: their real (OAuth) name, or
// their in-game display_name if we don't have a real name yet, or a final
// fallback (usually the id). Everything player-facing in the dash goes through
// this so we never surface a self-chosen display_name when a real name exists.
export function playerLabel(
  u: { real_name?: string | null; display_name?: string | null } | null | undefined,
  fallback = "",
): string {
  return (u?.real_name || u?.display_name || fallback).trim();
}

function ageOn(birthday: Date, at: Date): number {
  let age = at.getFullYear() - birthday.getFullYear();
  const m = at.getMonth() - birthday.getMonth();
  if (m < 0 || (m === 0 && at.getDate() < birthday.getDate())) age--;
  return age;
}

// Hack Club's YSWS guidelines need an "Override Age Justification" when the
// submitter turns 19 between shipping a project and it being reviewed , flags
// that window so the reviewer can document it. null birthday/shippedAt (most
// players, until they fill in /account) means we can't tell, so no flag.
export function turnedNineteenSinceShipping(
  birthday: string | null | undefined,
  shippedAt: string | null | undefined,
): boolean {
  if (!birthday || !shippedAt) return false;
  const bday = new Date(decryptPII(birthday));
  const shipped = new Date(shippedAt);
  if (Number.isNaN(bday.getTime()) || Number.isNaN(shipped.getTime())) return false;
  return ageOn(bday, shipped) < 19 && ageOn(bday, new Date()) >= 19;
}

export interface ViolationRow {
  id: number;
  user_id: string;
  kind: string;
  content: string;
  created_at: string;
  users?: Pick<UserRow, "id" | "display_name" | "real_name" | "slack_id"> | null;
}

export interface BanRow {
  id: number;
  user_id: string;
  reason: string;
  banned_by: string;
  expires_at: string | null;
  lifted_at: string | null;
  created_at: string;
  users?: Pick<UserRow, "id" | "display_name" | "real_name"> | null;
}

export interface ProjectRow {
  id: number;
  user_id: string;
  name: string;
  description: string | null;
  repo_url: string | null;
  demo_url: string | null;
  hackatime_projects: string[];
  hackatime_seconds: number;
  status: string;
  review_note: string;
  review_note_by: string;
  approved_hours: number | null;
  /** Approved total frozen when an update was shipped; update Airtable rows carry approved_hours minus this. */
  prior_approved_hours: number;
  image_url: string;
  level: number;
  project_type: string | null;
  is_game: boolean;
  kind: string;
  needs_funding: boolean;
  funding_usd: number;
  funding_deducted_px: number;
  bom_url: string;
  cart_screenshot_urls: string[];
  used_ai: boolean;
  ai_notes: string;
  // AI pre-check (apps/server/src/precheck/), read through lib/precheck.ts.
  ai_review_status?: string;
  ai_review_started_at?: string | null;
  ai_review_summary?: string;
  ai_review_findings?: unknown;
  ai_review_error?: string;
  is_update: boolean;
  update_notes: string;
  ship_note: string;
  other_ysws: boolean;
  other_ysws_notes: string;
  system_note: string;
  imported_ysws_entry_id: string | null;
  imported_from_ysws: string | null;
  imported_ysws_hours: number | null;
  imported_ysws_approved_at: string | null;
  archived_at: string | null;
  rejected_at: string | null;
  reject_reason: string;
  reject_by: string;
  banned_at: string | null;
  ban_reason: string;
  ban_by: string;
  /** Long random token for the public, no-login journal-only page (see
   * ensureJournalShareToken below and apps/game/web/journals). Null until
   * lazily generated, the first time this project is pushed to Airtable. */
  journal_share_token: string | null;
  reviewing_by: string;
  reviewing_at: string | null;
  first_pass_by: string;
  first_pass_at: string | null;
  first_pass_note: string;
  first_pass_hours: number | null;
  first_pass_verdict: string | null;
  // Second pass is now Robert's fraud review (lib/robertSync.ts), not a
  // human triage step - a landed review always writes second_pass_by
  // "Robert" and verdict "not_fraud" (parking it for a super's real verdict
  // in Spot check), carrying Robert's own note here. second_pass_hours is
  // unused by Robert (null) - kept for the Spot check reviewer to still see
  // what a verdict's hours were historically. null verdict = still parked
  // in fraud_review, awaiting Robert (see the Second pass tab).
  second_pass_by: string;
  second_pass_at: string | null;
  second_pass_note: string;
  second_pass_hours: number | null;
  second_pass_verdict: string | null;
  shipped_at: string | null;
  // First ever ship; shipped_at restarts on every reship (migration 0208).
  first_shipped_at?: string | null;
  created_at: string;
  sidequest_id: number | null;
  trial_prize_order_id: number | null;
  eligibility_attested: boolean;
  // Reviewer-only cosmetic flag, see toggleProjectPeak in actions.ts. Never
  // player-set, never affects payout.
  is_peak: boolean;
  // Robert fraud review (telescreen.hackclub.com), the fraud determination
  // now - see lib/robert.ts/robertSync.ts. robert_error holds the last
  // submission failure so a stuck project explains itself in the UI.
  // robert_state is Robert's own project state at last sync (awaiting_review
  // / awaiting_outcome / rejected_fraud / decided).
  robert_project_id: string | null;
  robert_submitted_at: string | null;
  robert_trust_score: number | null;
  robert_note: string | null;
  robert_reviewed_at: string | null;
  robert_state: string | null;
  robert_outcome: string | null;
  robert_outcome_at: string | null;
  robert_error: string;
  // Airtable YSWS push (see sendProjectToAirtable in app/actions.ts) - the
  // Airtable record id once this project has been pushed, so a re-send
  // updates the existing row instead of creating a duplicate.
  airtable_record_id: string | null;
  // Second-pass checklist (see updateSecondPassChecklist in app/actions.ts) -
  // replaces Joe's automated fraud pass with the final reviewer's own checks.
  second_pass_telescreen_checked: boolean;
  second_pass_hours_deflated: boolean;
  second_pass_heartbeats_added: boolean;
  // A past reviewer override that counted Hackatime hours from before the
  // global hackatimeCutoff for this one project. The override can no longer
  // be set from the dashboard; these only describe ones already applied.
  // hours_extended_since is the "since" date used; null means none.
  hours_extended_since: string | null;
  hours_extended_by: string;
  hours_extended_note: string;
  // Post-approval hour correction from the project page, see
  // deflateProjectHours in app/actions.ts - opposite direction from
  // hours_extended_* above. hours_deflated_at null = never deflated.
  deflation_reason: string;
  hours_deflated_at: string | null;
  hours_deflated_by: string;
  // Super-admin-only hold: blocks submitting any verdict on this project
  // while set (still visible in the queue). See holdReview/releaseReviewHold
  // in app/actions.ts. hold_at null = not held.
  hold_at: string | null;
  hold_by: string;
  hold_reason: string;
  // The reviewer who first requested changes on this project, when it's back
  // in first pass: only they (and owners) can review it for 3 days after the
  // re-ship, see lib/reviewAssignment.ts. '' = nobody.
  assigned_reviewer_slack_id: string;
  assigned_at: string | null;
  assignment_reminded_at: string | null;
  // Optional super-admin QA pass over second_review projects (the Spot check
  // tab, markSpotChecked in app/actions.ts). Doesn't gate the project - purely
  // a "has a super looked at how this was reviewed" marker. Global once set
  // (not per-admin), and reset back to null whenever a project re-enters
  // second_review from a fresh first-pass approval.
  spot_checked_at: string | null;
  spot_checked_by: string;
  // Shared review-form draft (ReviewForm.tsx's saveDraft, one per project -
  // last writer wins), so a super leaving notes while spot-checking is
  // visible to whoever opens the project next, not stuck in their own
  // browser's localStorage. Cleared the moment a real verdict is submitted
  // (see reviewProject in app/actions.ts).
  review_draft: Record<string, string | number> | null;
  review_draft_by: string;
  review_draft_at: string | null;
}

export interface PlayerStateRow {
  user_id: string;
  scene: string;
  pos_x: number;
  pos_y: number;
  direction: string;
  updated_at: string;
}

export interface ModActionRow {
  id: number;
  user_id: string;
  action: string;
  detail: string;
  actor: string;
  created_at: string;
}

export interface AdminRow {
  slack_id: string;
  name: string;
  permissions: string[];
  added_by: string;
  created_at: string;
}

export async function getAdmin(slackId: string): Promise<AdminRow | null> {
  const { data, error } = await db
    .from("admins")
    .select("*")
    .eq("slack_id", slackId)
    .maybeSingle();
  if (error) {
    console.error("getAdmin", error.message);
    return null;
  }
  return (data as AdminRow) ?? null;
}

// One-query role lookup. The root layout asks for this before rendering any
// page, so a short in-process cache removes the database round trip on most
// navigations. Team changes clear the affected entry immediately; a direct DB
// edit (or a change made on another instance) can take up to the TTL to land.
// Owners never depend on this cache: ADMIN_SLACK_IDS is read from the env.
const ACCESS_FACTS_TTL_MS = 30_000;
type AccessFacts = { permissions: string[] | null; isHelper: boolean; isFulfiller: boolean };
const accessFactsCache = new Map<string, { at: number; value: AccessFacts }>();
const accessFactsCacheOn = () => process.env.NODE_ENV === "production";

export function clearAccessFactsCache(slackId?: string): void {
  if (slackId) accessFactsCache.delete(slackId);
  else accessFactsCache.clear();
}

export async function getAccessFacts(slackId: string): Promise<AccessFacts> {
  const hit = accessFactsCacheOn() ? accessFactsCache.get(slackId) : undefined;
  if (hit && Date.now() - hit.at < ACCESS_FACTS_TTL_MS) return hit.value;
  try {
    const rows = await sql`
      select
        (select permissions from admins where slack_id = ${slackId}) as permissions,
        exists(select 1 from helpers where slack_user_id = ${slackId}) as is_helper,
        exists(select 1 from fulfillers where slack_user_id = ${slackId}) as is_fulfiller
    `;
    const r = rows[0];
    const value = {
      permissions: (r?.permissions as string[] | null) ?? null,
      isHelper: !!r?.is_helper,
      isFulfiller: !!r?.is_fulfiller,
    };
    if (accessFactsCacheOn()) accessFactsCache.set(slackId, { at: Date.now(), value });
    return value;
  } catch (e) {
    console.error("getAccessFacts", (e as Error).message);
    return { permissions: null, isHelper: false, isFulfiller: false };
  }
}

// Which guidelines version this reviewer has acknowledged (null = never).
export async function getGuidelinesAck(slackId: string): Promise<number | null> {
  const { data, error } = await db
    .from("reviewer_guidelines_ack")
    .select("version")
    .eq("slack_id", slackId)
    .maybeSingle();
  if (error) {
    console.error("getGuidelinesAck", error.message);
    return null;
  }
  return data ? Number((data as { version: number }).version) : null;
}

// Dashboard preferences for one staff member (theme, accent, confetti...).
// Falls back to the defaults on any error, so a missing row or table can never
// take the dashboard down. The root layout reads this on every page, before
// any page content can render, so a short in-process cache keeps the common
// case at zero database round trips; saves clear the entry immediately.
const STAFF_SETTINGS_TTL_MS = 60_000;
const staffSettingsCache = new Map<string, { at: number; value: StaffSettings }>();
// Keep dev honest: editing settings should show up immediately there.
const settingsCacheOn = () => process.env.NODE_ENV === "production";

export const getStaffSettings = cache(async (slackId: string): Promise<StaffSettings> => {
  const hit = settingsCacheOn() ? staffSettingsCache.get(slackId) : undefined;
  if (hit && Date.now() - hit.at < STAFF_SETTINGS_TTL_MS) return hit.value;
  const { data, error } = await db.from("staff_settings").select("settings").eq("slack_id", slackId).maybeSingle();
  if (error) {
    console.error("getStaffSettings", error.message);
    return DEFAULT_STAFF_SETTINGS;
  }
  const parsed = parseStaffSettings((data as { settings: unknown } | null)?.settings);
  if (settingsCacheOn()) staffSettingsCache.set(slackId, { at: Date.now(), value: parsed });
  return parsed;
});

export async function saveStaffSettingsRow(slackId: string, settings: StaffSettings): Promise<boolean> {
  const { error } = await db
    .from("staff_settings")
    .upsert({ slack_id: slackId, settings, updated_at: new Date().toISOString() }, { onConflict: "slack_id" });
  if (error) console.error("saveStaffSettings", error.message);
  else staffSettingsCache.delete(slackId);
  return !error;
}

export async function ackGuidelines(slackId: string, version: number): Promise<void> {
  const { error } = await db
    .from("reviewer_guidelines_ack")
    .upsert(
      { slack_id: slackId, version, acked_at: new Date().toISOString() },
      { onConflict: "slack_id" },
    );
  if (error) console.error("ackGuidelines", error.message);
}

export async function listAdmins(): Promise<AdminRow[]> {
  const { data, error } = await db
    .from("admins")
    .select("*")
    .order("created_at", { ascending: true });
  if (error) {
    console.error("listAdmins", error.message);
    return [];
  }
  return (data ?? []) as AdminRow[];
}

// Player display names keyed by linked Slack id , used as a fallback when the
// Slack handle lookup is unavailable (e.g. missing app keys).
export async function displayNamesBySlackId(ids: string[]): Promise<Map<string, string>> {
  const clean = [...new Set(ids.filter(Boolean))];
  if (clean.length === 0) return new Map();
  const { data, error } = await db
    .from("users")
    .select("slack_id, display_name, real_name")
    .in("slack_id", clean);
  if (error) {
    console.error("displayNamesBySlackId", error.message);
    return new Map();
  }
  const out = new Map<string, string>();
  for (const u of data ?? []) {
    const label = (u.real_name || u.display_name) as string;
    if (u.slack_id && label) out.set(u.slack_id as string, label);
  }
  return out;
}

// Team changes (reviewer/helper/fulfiller grants) are written to audit_log as
// `team.change` rows by recordTeamChange in app/actions.ts; the meta carries
// what the old team_log table did. team_log itself is no longer written, but
// its rows are still read so the history from before the relaunch stays
// visible (source "legacy", not undoable).
export interface TeamLogRow {
  id: number;
  source: "audit" | "legacy";
  slack_id: string;
  name: string;
  action: string;
  before: string[];
  after: string[];
  actor: string;
  reason: string;
  created_at: string;
}

export interface TeamChangeMeta {
  slack_id: string;
  name: string;
  change: string;
  before: string[];
  after: string[];
  actor: string;
  reason: string;
}

function teamRowFromAudit(r: { id: number | string; at: string | Date; meta: unknown }): TeamLogRow {
  const m = (typeof r.meta === "string" ? JSON.parse(r.meta) : r.meta) as Partial<TeamChangeMeta>;
  return {
    id: Number(r.id),
    source: "audit",
    slack_id: m.slack_id ?? "",
    name: m.name ?? "",
    action: m.change ?? "updated",
    before: m.before ?? [],
    after: m.after ?? [],
    actor: m.actor ?? "",
    reason: m.reason ?? "",
    created_at: new Date(r.at).toISOString(),
  };
}

export async function getTeamChange(id: number): Promise<TeamLogRow | null> {
  try {
    const rows = await sql`
      select id, at, meta from audit_log
      where id = ${id} and app = 'internal-dashboard' and action = 'team.change' and result = 'ok'`;
    return rows[0] ? teamRowFromAudit(rows[0] as never) : null;
  } catch (e) {
    console.error("getTeamChange", (e as Error).message);
    return null;
  }
}

export async function listTeamLog(limit = 20): Promise<TeamLogRow[]> {
  const [fresh, legacy] = await Promise.all([
    sql`
      select id, at, meta from audit_log
      where app = 'internal-dashboard' and action = 'team.change' and result = 'ok'
      order by at desc limit ${limit}`.catch((e: Error) => {
      console.error("listTeamLog", e.message);
      return [];
    }),
    db
      .from("team_log")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit),
  ]);
  const rows = [
    ...(fresh as unknown as { id: number; at: string; meta: unknown }[]).map(teamRowFromAudit),
    ...((legacy.data ?? []) as Omit<TeamLogRow, "source">[]).map((r) => ({ ...r, source: "legacy" as const })),
  ];
  return rows
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, limit);
}

export function banIsActive(b: BanRow): boolean {
  if (b.lifted_at) return false;
  if (!b.expires_at) return true;
  return new Date(b.expires_at).getTime() > Date.now();
}

// One round trip instead of nine: these are all scalar subqueries over the
// same connection, and the overview is the most-visited page in the dashboard.
export async function getStats() {
  const now = new Date();
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
  const monthAgo = new Date(Date.now() - 30 * 86400_000).toISOString();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  try {
    const rows = await sql`
      select
        (select count(*) from users)::int as players,
        (select count(*) from projects)::int as projects,
        (select count(*) from violations)::int as violations,
        (select count(*) from violations where created_at >= ${weekAgo})::int as violations_7d,
        (select count(*) from bans
          where lifted_at is null and (expires_at is null or expires_at > now()))::int as active_bans,
        (select count(*) from users where created_at >= ${todayStart.toISOString()})::int as players_today,
        (select count(*) from users where created_at >= ${weekAgo})::int as players_week,
        (select count(*) from users where created_at >= ${monthAgo})::int as players_month,
        (select count(*) from projects where created_at >= ${weekAgo})::int as projects_week
    `;
    const r = rows[0] ?? {};
    return {
      players: Number(r.players) || 0,
      projects: Number(r.projects) || 0,
      violations: Number(r.violations) || 0,
      violations7d: Number(r.violations_7d) || 0,
      activeBans: Number(r.active_bans) || 0,
      playersToday: Number(r.players_today) || 0,
      playersWeek: Number(r.players_week) || 0,
      playersMonth: Number(r.players_month) || 0,
      projectsWeek: Number(r.projects_week) || 0,
    };
  } catch (e) {
    console.error("getStats", (e as Error).message);
    return {
      players: 0,
      projects: 0,
      violations: 0,
      violations7d: 0,
      activeBans: 0,
      playersToday: 0,
      playersWeek: 0,
      playersMonth: 0,
      projectsWeek: 0,
    };
  }
}

export interface GrowthPoint {
  date: string;
  total: number;
  added: number;
}

function emptyGrowthSeries(days: number): GrowthPoint[] {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const start = today.getTime() - (days - 1) * 86400_000;
  return Array.from({ length: days }, (_, i) => ({
    date: new Date(start + i * 86400_000).toISOString().slice(0, 10),
    total: 0,
    added: 0,
  }));
}

// Daily totals for all three series in one query. The old version paged every
// created_at row out of Postgres (1000 at a time) and bucketed in JS; this
// groups in the database, so only `days` rows come back per series.
export const getGrowthSeries = cache(async (days = 30) => {
  try {
    const rows = (await sql`
      with bounds as (
        select ((now() at time zone 'utc')::date - ${days - 1}::int) as start_day,
               (now() at time zone 'utc')::date as end_day
      ),
      days as (
        select generate_series(b.start_day::timestamp, b.end_day::timestamp, interval '1 day')::date as day
        from bounds b
      ),
      counts as (
        select 'players'::text as kind, (created_at at time zone 'utc')::date as day, count(*)::int as added
          from users group by 2
        union all
        select 'projects', (created_at at time zone 'utc')::date, count(*)::int
          from projects group by 2
        union all
        select 'violations', (created_at at time zone 'utc')::date, count(*)::int
          from violations group by 2
      ),
      prior as (
        select c.kind, coalesce(sum(c.added), 0)::int as n
        from counts c, bounds b
        where c.day < b.start_day
        group by c.kind
      ),
      grid as (
        select k.kind, d.day
        from (values ('players'), ('projects'), ('violations')) as k(kind)
        cross join days d
      )
      select g.kind,
             to_char(g.day, 'YYYY-MM-DD') as date,
             coalesce(c.added, 0)::int as added,
             (coalesce(p.n, 0) + sum(coalesce(c.added, 0)) over (partition by g.kind order by g.day))::int as total
      from grid g
      left join counts c on c.kind = g.kind and c.day = g.day
      left join prior p on p.kind = g.kind
      order by g.kind, g.day
    `) as unknown as { kind: string; date: string; added: number; total: number }[];
    const series = (kind: string) =>
      rows
        .filter((r) => r.kind === kind)
        .map((r) => ({ date: r.date, total: Number(r.total), added: Number(r.added) }));
    const players = series("players");
    return {
      players: players.length ? players : emptyGrowthSeries(days),
      projects: series("projects"),
      violations: series("violations"),
    };
  } catch (e) {
    console.error("getGrowthSeries", (e as Error).message);
    const zero = emptyGrowthSeries(days);
    return { players: zero, projects: zero, violations: zero };
  }
});

export interface ProjectWithUser extends ProjectRow {
  users?: Pick<UserRow, "id" | "display_name" | "real_name" | "slack_id" | "birthday"> | null;
}

// Lazily generates (or returns the existing) public journal-share token for a
// project - see journal_share_token on ProjectRow and apps/game/web/journals
// for the page it powers. Called from pushProjectToAirtable (both the
// automatic push on approval and the manual "Re-send to Airtable" button) so
// every approved project ends up with a stable token the first time it's
// pushed, without needing a separate migration step for new approvals.
// 192 random bits, base64url-encoded (~32 chars) - long enough that guessing
// one isn't practical, short enough to paste into a URL.
export async function ensureJournalShareToken(projectId: number): Promise<string | null> {
  const { data: existing, error: readError } = await db
    .from("projects")
    .select("journal_share_token")
    .eq("id", projectId)
    .maybeSingle();
  if (readError) {
    console.error("ensureJournalShareToken (read)", readError.message);
    return null;
  }
  if (existing?.journal_share_token) return existing.journal_share_token as string;

  const token = randomBytes(24).toString("base64url");
  const { error: writeError } = await db
    .from("projects")
    .update({ journal_share_token: token })
    .eq("id", projectId);
  if (writeError) {
    console.error("ensureJournalShareToken (write)", writeError.message);
    return null;
  }
  return token;
}

// The review queues (first pass, Awaiting Robert, Spot check, Proposed bans,
// Reviewed) render through ReviewTable, a client component, so every row is
// serialized into the browser payload. They never select real_name: a
// first-pass reviewer must not receive a builder's legal name (see
// canSeeBuilderPII in lib/reviewAccess.ts), and the queue shows the Slack
// handle / display name to everyone anyway.
const QUEUE_FIELDS = [
  "id",
  "user_id",
  "name",
  "image_url",
  "level",
  "project_type",
  "is_game",
  "kind",
  "status",
  "needs_funding",
  "funding_usd",
  "is_peak",
  "is_update",
  "hold_at",
  "hold_reason",
  "first_pass_by",
  "first_pass_at",
  "first_shipped_at",
  "shipped_at",
  "reviewing_by",
  "reviewing_at",
  "hackatime_projects",
  "hackatime_seconds",
  "ai_review_status",
  "ai_review_started_at",
  "assigned_reviewer_slack_id",
  "assigned_at",
  "assignment_reminded_at",
] as const;
const QUEUE_SELECT = `${QUEUE_FIELDS.join(", ")}, users(id, display_name, slack_id)`;

export interface ShippedProject extends Pick<ProjectRow, (typeof QUEUE_FIELDS)[number]> {
  users?: Pick<UserRow, "id" | "display_name" | "slack_id"> | null;
  hours: number;
  hackatimeHours: number;
  journalHours: number;
  entries: number;
  own?: boolean;
  /** Slack id of another reviewer actively holding this, if any. */
  claimedBy?: string;
}

export interface IdeaWithUser {
  id: number;
  user_id: string;
  title: string;
  body: string;
  created_at: string;
  banned_at: string | null;
  ban_reason: string;
  ban_by: string;
  users?: Pick<UserRow, "id" | "display_name" | "real_name"> | null;
}

async function hydrateHours(projects: ShippedProject[]): Promise<ShippedProject[]> {
  if (projects.length === 0) return projects;
  const rows = await sql`
    select project_id, sum(hours)::float8 as h, count(*)::int as n
    from project_journals
    where project_id = any(${projects.map((p) => Number(p.id))}::bigint[])
    group by project_id
  `;
  const totals = new Map<number, { h: number; n: number }>();
  for (const r of rows) totals.set(Number(r.project_id), { h: Number(r.h) || 0, n: Number(r.n) || 0 });
  for (const p of projects) {
    const cur = totals.get(Number(p.id)) ?? { h: 0, n: 0 };
    p.journalHours = Math.round(cur.h * 10) / 10;
    p.hackatimeHours = Math.round(((p.hackatime_seconds ?? 0) / 3600) * 10) / 10;
    p.hours = p.hackatimeHours > 0 ? p.hackatimeHours : p.journalHours;
    p.entries = cur.n;
  }
  return projects;
}

// A project claimed by another reviewer stays hidden from the queue for this
// long. A real review (especially hardware, with BOM/photos to go through)
// can easily run past 15 minutes, and the reviewer's own page load is the
// only thing that ever refreshed this timestamp - so a genuinely active
// review would silently drop its lock partway through, letting a second
// reviewer pick up the same project. Raised to 30 minutes and paired with a
// heartbeat (ReviewHeartbeat component + heartbeatReview action) that
// refreshes this while the holder is still on the page, so the lock only
// ever expires once they've actually left.
export const REVIEW_LOCK_MS = 30 * 60 * 1000;

function claimedByOther(p: ShippedProject, viewer?: string): boolean {
  const holder = activeReviewClaim(p, Date.now(), REVIEW_LOCK_MS);
  return !!holder && holder !== viewer;
}

// Tags rows another reviewer is actively holding instead of dropping them.
// The queues used to filter these out entirely, which made projects blink out
// of the list with no explanation and left reviewers unsure whether something
// had been handled or had simply vanished. The detail page still refuses the
// claim (see claimReview + the "already reviewing this" banner on
// app/review/[id]/page.tsx), so showing them costs nothing and the queue stops
// lying about its own length.
export function annotateClaims(rows: ShippedProject[], viewer?: string): ShippedProject[] {
  for (const p of rows) {
    if (claimedByOther(p, viewer)) p.claimedBy = p.reviewing_by as string;
  }
  return rows;
}

// A reviewer may see their own submission in the queue (flagged) but the
// detail page and actions never let them grade it.
function ownedByViewer(p: ShippedProject, viewer?: string): boolean {
  return !!viewer && !!p.users?.slack_id && p.users.slack_id === viewer;
}

// Review queue: shipped projects oldest-first. By default anything another
// reviewer is actively holding is dropped, which is what nextReviewId wants
// (never auto-advance someone onto a project they can't action). The queue
// page passes includeClaimed so it can show them with a "being reviewed" tag
// instead - see annotateClaims.
// Longest wait first, where the wait starts at queueWaitSince (lib/queueWait.ts):
// the very first ship for a first ship or a fix-and-reship, but the update ship
// itself for an update of an already approved project. Array.sort is stable,
// so ties keep the database order.
function oldestWaitFirst<T extends QueueWaitInput>(rows: T[]): T[] {
  return [...rows].sort((a, b) => queueWaitStartMs(a) - queueWaitStartMs(b));
}

export async function listShippedProjects(
  viewer?: string,
  kind?: "software" | "hardware",
  opts?: { includeClaimed?: boolean },
): Promise<ShippedProject[]> {
  let q = db
    .from("projects")
    .select(QUEUE_SELECT)
    .eq("status", "shipped")
    .is("archived_at", null)
    .is("rejected_at", null)
    .is("banned_at", null);
  if (kind) q = q.eq("kind", kind);
  const { data, error } = await q
    .order("shipped_at", { ascending: true })
    .limit(500);
  if (error) {
    console.error("listShippedProjects", error.message);
    return [];
  }
  // Strictly longest total wait first. Projects that were re-shipped after
  // changes (reverted_at is set on their reship) used to jump to the front
  // ahead of everything, which buried much older first-time ships behind them.
  // A ship whose AI pre-check is still running may be sent straight back to
  // the maker, so it waits out of sight (a few minutes at most).
  const rows = oldestWaitFirst((data ?? []) as ShippedProject[]).filter((p) => !isPrecheckRunning(p));
  const visible = opts?.includeClaimed
    ? annotateClaims(rows, viewer)
    : rows.filter((p) => !claimedByOther(p, viewer));
  for (const p of visible) if (ownedByViewer(p, viewer)) p.own = true;
  return hydrateHours(visible);
}

// One fetch per request
const shippedQueueForRequest = cache(
  (viewer: string | undefined, kind: "software" | "hardware" | undefined) =>
    listShippedProjects(viewer, kind, { includeClaimed: true }),
);
export function listShippedQueueCached(
  viewer?: string,
  kind?: "software" | "hardware",
): Promise<ShippedProject[]> {
  return shippedQueueForRequest(viewer, kind);
}

// Claim a submission for a reviewer. Returns { ok:false, by } if someone else
// holds an active claim.
export async function claimReview(
  projectId: number,
  viewer: string,
): Promise<{ ok: boolean; by?: string }> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - REVIEW_LOCK_MS);
  const taken = await sql`
    update projects
    set reviewing_by = ${viewer}, reviewing_at = ${now}
    where id = ${projectId}
      and status in ('shipped', 'second_review')
      and hold_at is null and banned_at is null
      and (reviewing_by = '' or reviewing_by = ${viewer} or reviewing_at is null or reviewing_at <= ${staleBefore})
    returning id
  `;
  if (taken.length > 0) return { ok: true };
  const held = await sql`select reviewing_by from projects where id = ${projectId}`;
  if (held.length === 0) return { ok: false };
  return { ok: false, by: (held[0].reviewing_by as string) || undefined };
}

// Whether a reviewer may open and act on a first-pass project. The queue page
// greys out what they can't click, but the project URL and the verdict form
// are reachable without it, so the rules are enforced here too (the review
// page and reviewProject call this). Owners are exempt. A project that isn't
// in first pass, or isn't in the queue list at all, is left to the existing
// checks.
export async function firstPassAccess(
  projectId: number,
  viewer: string,
  isOwner: boolean,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (isOwner) return { ok: true };
  const { data } = await db
    .from("projects")
    .select("status, kind, assigned_reviewer_slack_id, assigned_at, shipped_at")
    .eq("id", projectId)
    .maybeSingle();
  if (!data || data.status !== "shipped") return { ok: true };
  const now = Date.now();
  if (lockedForViewer(data as AssignmentFields, viewer, false, now))
    return {
      ok: false,
      message:
        "This project is reserved for the reviewer who requested its changes. It goes back to the shared queue if they don't review it within 3 days of the re-ship.",
    };
  return { ok: true };
}

// Second pass tab: projects that passed a first review and are parked
// awaiting Robert's fraud review (lib/robertSync.ts) - read-only now, no
// human fraud/not_fraud triage anymore (see 0206_robert_fraud_review.sql).
// A landed review moves a project on to Spot check (status becomes
// second_review, second_pass_verdict "not_fraud") instead of leaving it
// here, so this only ever shows projects still waiting on Robert. Oldest-
// first, hiding anything another reviewer holds. Ordered by shipped_at
// (when the player originally submitted it), the same field/direction
// listShippedProjects uses for the first-pass queue - not first_pass_at
// (when a first reviewer happened to get to it). A project that sat a long
// time waiting for its first pass has already made its player wait; a quick
// first pass on a project shipped more recently shouldn't cut in front of
// it just because the first-pass verdict landed sooner. The order is the
// total time waiting (first_shipped_at, see oldestWaitFirst), the same value
// the review table shows as "waited" - shipped_at restarts on every re-ship.
export async function listSecondReviewProjects(
  viewer?: string,
  kind?: "software" | "hardware",
  opts?: { includeClaimed?: boolean },
): Promise<ShippedProject[]> {
  let q = db
    .from("projects")
    .select(QUEUE_SELECT)
    .eq("status", "fraud_review")
    // A first-pass "ban" verdict is only a proposal (see reviewProject) -
    // it belongs in the dedicated Proposed bans tab (listProposedBanProjects),
    // not mixed into this tab, even though it also parks in fraud_review.
    .neq("first_pass_verdict", "banned")
    .is("archived_at", null)
    .is("rejected_at", null)
    .is("banned_at", null);
  if (kind) q = q.eq("kind", kind);
  const { data, error } = await q
    .order("shipped_at", { ascending: true })
    .limit(500);
  if (error) {
    console.error("listSecondReviewProjects", error.message);
    return [];
  }
  const rows = oldestWaitFirst((data ?? []) as ShippedProject[]);
  const visible = opts?.includeClaimed
    ? annotateClaims(rows, viewer)
    : rows.filter((p) => !claimedByOther(p, viewer));
  return hydrateHours(visible);
}

// The next project a reviewer should look at after finishing one, so the review
// flow jumps straight to the next in queue instead of dumping them back on the
// list page. Prefers the same stage they were just working (first pass vs final
// pass), then falls back to the other queue. Skips the project they just closed
// and anything they can't action (their own submission, or a final pass on a
// project they first-passed). Returns null when the queue is empty for them.
export async function nextReviewId(opts: {
  viewer: string; // reviewer slack id
  by: string; // actorName(access), matches first_pass_by
  canSecondPass: boolean;
  isSuper: boolean;
  // Owners and full_queue reviewers also skip the assignment reservation.
  fullQueue?: boolean;
  excludeId: number;
  prefer: "shipped" | "second_review";
  // A reviewer restricted to one queue (see reviewQueueScopeFor in
  // lib/guard.ts) must only ever be advanced within that queue - "both"
  // (or omitted) means no restriction, same as before this param existed.
  reviewQueues?: "software" | "hardware" | "both";
  // true when the project just closed was a spot-check final verdict, not a
  // fraud triage - "next" should then advance within Spot check (only ever
  // populated for a super) instead of the fraud-triage queue.
  spotCheck?: boolean;
}): Promise<number | null> {
  const { viewer, by, canSecondPass, isSuper, fullQueue, excludeId, prefer, reviewQueues, spotCheck } = opts;
  const kind = reviewQueues && reviewQueues !== "both" ? reviewQueues : undefined;

  // A held project (hold_at set) blocks canReview for everyone, including a
  // super admin - they'd have to release the hold first, a separate action -
  // so it must never be what "next" jumps a reviewer onto.
  // Only what the reviewer could open from the queue: everything except
  // projects reserved for another reviewer. See openableQueueIds.
  const queue = await listShippedProjects(viewer, kind, { includeClaimed: true });
  const openIds = openableQueueIds(queue, viewer, isSuper || !!fullQueue, Date.now());
  const firstPass = queue.filter(
    // Nobody, owners included, is advanced onto their own submission.
    (p) => p.id !== excludeId && !p.hold_at && !p.own && !p.claimedBy && openIds.has(Number(p.id)),
  );
  const finalPass =
    spotCheck && isSuper
      ? (await listSpotCheckProjects(viewer, kind)).filter(
          (p) => p.id !== excludeId && !p.hold_at && p.users?.slack_id !== viewer,
        )
      : canSecondPass
        ? (await listSecondReviewProjects(viewer, kind)).filter(
            (p) =>
              p.id !== excludeId &&
              !p.hold_at &&
              p.users?.slack_id !== viewer &&
              // By Slack id, not the "Name (SlackID)" label (renames).
              (isSuper || slackIdFromActorName(p.first_pass_by) !== viewer),
          )
        : [];

  // Advance to the project right after the one just closed, not the head of
  // the queue - otherwise a reviewer on #14 gets bounced back to #1. The
  // closed project has already left the queue, so locate its slot by the same
  // sort key the lists use (total wait, oldest first).
  const { data: closed } = await db
    .from("projects")
    .select("shipped_at, first_shipped_at, is_update")
    .eq("id", excludeId)
    .maybeSingle();
  type SortRow = QueueWaitInput;
  const sortKey = (p: SortRow): [number, number] => [0, queueWaitStartMs(p)];
  const pickAfter = (list: ShippedProject[]): ShippedProject | undefined => {
    if (!closed) return list[0];
    const [cg, ct] = sortKey(closed as SortRow);
    const after = list.find((p) => {
      const [g, t] = sortKey(p);
      return g > cg || (g === cg && t > ct);
    });
    // Nothing later in the queue: wrap to the oldest instead of dead-ending.
    return after ?? list[0];
  };

  const order =
    prefer === "second_review" ? [finalPass, firstPass] : [firstPass, finalPass];
  for (const list of order) {
    const next = pickAfter(list);
    if (next) return next.id;
  }
  return null;
}

// Credit a project's approval to the owner's pixel balance exactly once. The
// atomic insert-and-increment lives in a Postgres function so the game can
// never write pixels and repeats can't double-credit.
export async function creditProjectPixels(
  userId: string,
  projectId: number,
  amount: number,
  hours: number,
  by: string,
): Promise<void> {
  try {
    await retryProjectPixelCredit(() => db.rpc("credit_project_pixels", {
      p_user_id: userId,
      p_project_id: projectId,
      p_amount: amount,
      p_hours: hours,
      p_created_by: by,
    }));
  } catch (e) {
    // A failed credit must never be silently treated as a paid approval.
    // This does not make review state + payout transactional; the approval
    // reconciliation workflow must still handle any persistent failure.
    console.error("creditProjectPixels", { projectId, error: (e as Error).message });
    throw e;
  }
}

// Claw back everything a project was credited (verdict reverted). Returns the
// number of pixels removed, for logging.
export async function revokeProjectPixels(
  userId: string,
  projectId: number,
  by: string,
): Promise<number> {
  const { data, error } = await db.rpc("revoke_project_pixels", {
    p_user_id: userId,
    p_project_id: projectId,
    p_created_by: by,
  });
  if (error) {
    console.error("revokeProjectPixels", error.message);
    return 0;
  }
  return Number(data) || 0;
}

// Net pixels one beneficiary has been credited on a project so far (for delta
// display). Scoped by user_id, not just project_id, a collaborative project
// can have several independent beneficiaries, and credit_project_pixels
// (0081_project_collaborators.sql) scopes its own "already credited" lookup
// the same way.
export async function projectPixelTotal(projectId: number, userId: string): Promise<number> {
  const { data, error } = await db
    .from("pixel_transactions")
    .select("amount")
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .in("reason", ["project_approved", "review_reverted"]);
  if (error) {
    console.error("projectPixelTotal", error.message);
    return 0;
  }
  return (data ?? []).reduce((s, t) => s + (Number(t.amount) || 0), 0);
}

// Reviewed: projects that already got a verdict, most-recent first.
export async function listReviewedProjects(): Promise<ShippedProject[]> {
  const { data, error } = await db
    .from("projects")
    .select(QUEUE_SELECT)
    .in("status", ["approved", "needs_changes"])
    .is("archived_at", null)
    .order("shipped_at", { ascending: false })
    .limit(500);
  if (error) {
    console.error("listReviewedProjects", error.message);
    return [];
  }
  return hydrateHours((data ?? []) as ShippedProject[]);
}

// Pending-review count for the "Needs review" badges (sidebar nav + the
// /review tab bar) - first-pass ("shipped") work only. Second-pass
// ("second_review") work has its own dedicated count (countSecondPassReviews)
// and its own "Second pass" tab/badge - folding it in here used to make
// "Needs review" show a combined total that didn't match either queue it was
// supposed to summarize.
//
// /api/review/pending's caller (LiveReview) only watches this for a change to
// refresh on and never shows the number.
//
// Projects another reviewer is holding are counted, matching what
// listShippedProjects(..., { includeClaimed: true }) now puts in the list:
// the badge and the list it labels have to agree, or one of them is lying.
export async function countPendingReviews(
  opts?: { viewer?: string },
): Promise<number> {
  void opts;
  const hideAfter = new Date(Date.now() - PRECHECK_HIDE_MS);
  try {
    const rows = await sql`
      select count(*)::int as n
      from projects
      where status = 'shipped'
        and archived_at is null and rejected_at is null and banned_at is null
        and not (ai_review_status = 'pending' and coalesce(ai_review_started_at > ${hideAfter}, false))
    `;
    return Number(rows[0]?.n) || 0;
  } catch (e) {
    console.error("countPendingReviews", (e as Error).message);
    return 0;
  }
}

// All tab badges, one query
export const countReviewTabs = cache(async (): Promise<{ pending: number; spotCheck: number; proposedBans: number }> => {
  const hideAfter = new Date(Date.now() - PRECHECK_HIDE_MS);
  try {
    const rows = await sql`
      select
        count(*) filter (
          where status = 'shipped'
            and not (ai_review_status = 'pending' and coalesce(ai_review_started_at > ${hideAfter}, false))
        )::int as pending,
        count(*) filter (where status = 'second_review' and second_pass_verdict = 'not_fraud')::int as spot_check,
        count(*) filter (where status = 'second_review' and first_pass_verdict = 'banned')::int as proposed_bans
      from projects
      where status in ('shipped', 'second_review')
        and archived_at is null and rejected_at is null and banned_at is null
    `;
    const r = rows[0];
    return { pending: Number(r?.pending) || 0, spotCheck: Number(r?.spot_check) || 0, proposedBans: Number(r?.proposed_bans) || 0 };
  } catch (e) {
    console.error("countReviewTabs", (e as Error).message);
    return { pending: 0, spotCheck: 0, proposedBans: 0 };
  }
});

// Second-pass queue count for the "Second pass" tab badge (super-admins
// only), a cheap head count, same shape as countPendingReviews above.
export async function countSecondPassReviews(): Promise<number> {
  const { count, error } = await db
    .from("projects")
    .select("id", { count: "exact", head: true })
    .eq("status", "second_review")
    // Kept in sync with listSecondReviewProjects - a proposed ban belongs in
    // the Proposed bans tab/count, not this one, and an already-triaged
    // "not fraud" project belongs in the Spot check tab/count, not this one.
    .neq("first_pass_verdict", "banned")
    .is("second_pass_verdict", null)
    .is("archived_at", null)
    .is("rejected_at", null)
    .is("banned_at", null);
  if (error) {
    console.error("countSecondPassReviews", error.message);
    return 0;
  }
  return count ?? 0;
}

// Total hours sitting in the second-pass queue right now, for the tab badge
// next to countSecondPassReviews' project count. Same filter, and the same
// "Hackatime if tracked, else journal hours" rule hydrateHours uses per
// project - just summed across the whole queue instead of hydrated onto
// individual rows.
export async function sumSecondPassHours(): Promise<number> {
  const { data, error } = await db
    .from("projects")
    .select("id, hackatime_seconds")
    .eq("status", "second_review")
    .neq("first_pass_verdict", "banned")
    .is("second_pass_verdict", null)
    .is("archived_at", null)
    .is("rejected_at", null)
    .is("banned_at", null);
  if (error) {
    console.error("sumSecondPassHours", error.message);
    return 0;
  }
  const rows = (data ?? []) as { id: number; hackatime_seconds: number | null }[];
  if (rows.length === 0) return 0;
  const { data: journals } = await db
    .from("project_journals")
    .select("project_id, hours")
    .in(
      "project_id",
      rows.map((r) => r.id),
    );
  const journalTotals = new Map<number, number>();
  for (const j of journals ?? []) {
    const id = j.project_id as number;
    journalTotals.set(id, (journalTotals.get(id) ?? 0) + (Number(j.hours) || 0));
  }
  const total = rows.reduce((sum, r) => {
    const hackatimeHours = (r.hackatime_seconds ?? 0) / 3600;
    const journalHours = journalTotals.get(r.id) ?? 0;
    return sum + (hackatimeHours > 0 ? hackatimeHours : journalHours);
  }, 0);
  return Math.round(total * 10) / 10;
}

// Super-admin-only final-verdict queue: projects Robert already reviewed as
// "not fraud" (see lib/robertSync.ts - every real score lands here now,
// Robert's own "Fraud" range included, just with an owner alert attached),
// waiting on a super to actually approve & credit, request changes, or ban.
// This used to be a read-only QA audit over every second_review
// project; now that spot check IS the final verdict step, it behaves like
// listSecondReviewProjects (hides anything another reviewer is actively
// holding, unless includeClaimed).
export async function listSpotCheckProjects(
  viewer?: string,
  kind?: "software" | "hardware",
  opts?: { includeClaimed?: boolean },
): Promise<ShippedProject[]> {
  let q = db
    .from("projects")
    .select(QUEUE_SELECT)
    .eq("status", "second_review")
    .eq("second_pass_verdict", "not_fraud")
    .is("archived_at", null)
    .is("rejected_at", null)
    .is("banned_at", null);
  if (kind) q = q.eq("kind", kind);
  // Sorted by total wait (first_shipped_at) in JS below, not first_pass_at.
  const { data, error } = await q.order("shipped_at", { ascending: true }).limit(500);
  if (error) {
    console.error("listSpotCheckProjects", error.message);
    return [];
  }
  const rows = oldestWaitFirst((data ?? []) as ShippedProject[]);
  const visible = opts?.includeClaimed
    ? annotateClaims(rows, viewer)
    : rows.filter((p) => !claimedByOther(p, viewer));
  return hydrateHours(visible);
}

export async function countSpotCheckProjects(): Promise<number> {
  const { count, error } = await db
    .from("projects")
    .select("id", { count: "exact", head: true })
    .eq("status", "second_review")
    .eq("second_pass_verdict", "not_fraud")
    .is("archived_at", null)
    .is("rejected_at", null)
    .is("banned_at", null);
  if (error) {
    console.error("countSpotCheckProjects", error.message);
    return 0;
  }
  return count ?? 0;
}

// Proposed-ban queue: a first-pass reviewer's "ban" verdict never bans
// outright (see reviewProject's first-pass branch) - it parks the project in
// second_review with first_pass_verdict='banned' for a different, final
// reviewer to confirm or overturn. This surfaces just those, super-admin only
// (same as Second pass/Spot check), so a proposed ban doesn't get lost in the
// general second-pass queue. Read-only list - the actual confirm/overturn
// still happens on the project's own review page, which requires the same
// full audit-note fields as any other second-pass verdict.
export async function listProposedBanProjects(kind?: "software" | "hardware"): Promise<ShippedProject[]> {
  let q = db
    .from("projects")
    .select(QUEUE_SELECT)
    .eq("status", "second_review")
    .eq("first_pass_verdict", "banned")
    .is("archived_at", null)
    .is("rejected_at", null)
    .is("banned_at", null);
  if (kind) q = q.eq("kind", kind);
  // Sorted by total wait (first_shipped_at) in JS below, not first_pass_at.
  const { data, error } = await q.order("shipped_at", { ascending: true }).limit(500);
  if (error) {
    console.error("listProposedBanProjects", error.message);
    return [];
  }
  return hydrateHours(oldestWaitFirst((data ?? []) as ShippedProject[]));
}

export async function countProposedBanProjects(): Promise<number> {
  const { count, error } = await db
    .from("projects")
    .select("id", { count: "exact", head: true })
    .eq("status", "second_review")
    .eq("first_pass_verdict", "banned")
    .is("archived_at", null)
    .is("rejected_at", null)
    .is("banned_at", null);
  if (error) {
    console.error("countProposedBanProjects", error.message);
    return 0;
  }
  return count ?? 0;
}

export interface RobertReviewRow {
  id: number;
  name: string;
  status: string;
  approved_hours: number | null;
  hackatime_seconds: number | null;
  banned_at: string | null;
  robert_trust_score: number;
  robert_note: string | null;
  robert_reviewed_at: string | null;
  robert_state: string | null;
  users: { display_name: string | null; real_name: string | null; slack_id: string | null } | null;
}

// Every project Robert's fraud reviewer has scored, newest review first -
// the "Fraud reviews" tab. Includes projects that already left Spot check
// (approved, banned), unlike the Spot check queue.
export async function listRobertReviews(limit = 300): Promise<RobertReviewRow[]> {
  const { data, error } = await db
    .from("projects")
    .select(
      "id, name, status, approved_hours, hackatime_seconds, banned_at, robert_trust_score, robert_note, robert_reviewed_at, robert_state, users(display_name, real_name, slack_id)",
    )
    .not("robert_trust_score", "is", null)
    .order("robert_reviewed_at", { ascending: false, nullsFirst: false })
    .limit(limit);
  if (error) {
    console.error("listRobertReviews", error.message);
    return [];
  }
  return (data ?? []) as unknown as RobertReviewRow[];
}

async function attachPlayerNames(rows: (ModActionRow & { player_name?: string })[]) {
  const ids = [...new Set(rows.map((r) => r.user_id))];
  if (ids.length === 0) return;
  const { data: users } = await db.from("users").select("id, display_name, real_name").in("id", ids);
  const names = new Map((users ?? []).map((u) => [u.id as string, (u.real_name || u.display_name) as string]));
  for (const r of rows) r.player_name = names.get(r.user_id) ?? r.user_id;
}

function detailMatchesProject(detail: string, name: string): boolean {
  return detail === name || detail.startsWith(`${name}:`);
}

export interface ReviewAuditRow {
  id: number;
  project_id: number;
  user_id: string;
  reviewer: string;
  verdict: string;
  note: string;
  audit_note: string;
  claimed_hours: number;
  approved_hours: number | null;
  repo_opened: boolean;
  demo_opened: boolean;
  repo_seconds: number;
  demo_seconds: number;
  total_seconds: number;
  created_at: string;
  /** Slack ts of the #pixl-checkpoint post that announced this verdict, when there is one. */
  slack_thread_ts?: string | null;
  player_name: string;
  project_name: string;
}

// player_name is the builder's legal name only with opts.realNames (owners and
// final reviewers, canSeeBuilderPII in lib/reviewAccess.ts); otherwise their
// display_name. Defaults to the safe side so a new caller can't leak it.
export async function listReviewAudits(
  limit = 50,
  reviewerSlackId?: string,
  opts: { realNames?: boolean } = {},
): Promise<ReviewAuditRow[]> {
  let q = db
    .from("review_audits")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (reviewerSlackId) q = q.ilike("reviewer", `%(${reviewerSlackId})%`);
  const { data, error } = await q;
  if (error) {
    console.error("listReviewAudits", error.message);
    return [];
  }
  const rows = (data ?? []) as ReviewAuditRow[];
  const userIds = [...new Set(rows.map((r) => r.user_id))];
  const projectIds = [...new Set(rows.map((r) => r.project_id))];
  const [users, projects] = await Promise.all([
    userIds.length > 0
      ? db
          .from("users")
          .select(opts.realNames ? "id, display_name, real_name" : "id, display_name")
          .in("id", userIds)
      : Promise.resolve({ data: [] }),
    projectIds.length > 0
      ? db.from("projects").select("id, name").in("id", projectIds)
      : Promise.resolve({ data: [] }),
  ]);
  const names = new Map(
    ((users.data ?? []) as { id: string; display_name?: string | null; real_name?: string | null }[]).map((u) => [
      u.id,
      ((opts.realNames ? u.real_name : "") || u.display_name || "") as string,
    ]),
  );
  const projectNames = new Map((projects.data ?? []).map((p) => [p.id as number, p.name as string]));
  for (const r of rows) {
    r.player_name = names.get(r.user_id) || r.user_id;
    r.project_name = projectNames.get(r.project_id) ?? `#${r.project_id}`;
  }
  return rows;
}

// Every past review verdict for one project, straight off review_audits'
// project_id FK. Used for the review page's "Past reviews" tab , unlike the
// legacy mod_actions-derived `verdicts` on getProject below (matched by
// user_id + a detail.startsWith(project.name) heuristic, which silently
// drops entries after a rename and excludes banned/first_pass_banned
// entirely), this can't miss a review or a verdict type.
export async function listReviewAuditsForProject(projectId: number): Promise<ReviewAuditRow[]> {
  const { data, error } = await db
    .from("review_audits")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("listReviewAuditsForProject", error.message);
    return [];
  }
  return (data ?? []).map((r) => ({ ...(r as ReviewAuditRow), player_name: "", project_name: "" }));
}

// One row per reviewer label in review_audits, with how many audits they wrote.
// The audit page used to pull 50,000 rows just to count distinct reviewers.
export async function reviewAuditCounts(): Promise<{ reviewer: string; n: number }[]> {
  try {
    const rows = await sql`select reviewer, count(*)::int as n from review_audits group by reviewer`;
    return rows.map((r) => ({ reviewer: String(r.reviewer ?? ""), n: Number(r.n) || 0 }));
  } catch (e) {
    console.error("reviewAuditCounts", (e as Error).message);
    return [];
  }
}

// House-style examples for the AI review draft (see generateAiReviewDraftAction
// in app/actions.ts) - real reviewers' own technical-features/notes text from
// projects that actually reached a final, credited approval (verdict exactly
// "approved", never "first_pass_approved" - that's only ever a proposal, not
// a real reviewer's settled judgment). Most recent first, so the style stays
// current with however the team is actually writing these today. These are the
// same notes that get sent to Airtable, and the draft copies the thorough ones:
// the longest write-ups of the latest long-hours projects (pickStyleExamples).
export async function recentApprovedJustifications(limit = 4): Promise<StyleExample[]> {
  const { data, error } = await db
    .from("review_audits")
    .select("project_id, approved_hours, audit_note")
    .eq("verdict", "approved")
    .not("audit_note", "is", null)
    .neq("audit_note", "")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) {
    console.error("recentApprovedJustifications", error.message);
    return [];
  }
  const candidates: StyleCandidate[] = ((data ?? []) as {
    project_id: number;
    approved_hours: number | string | null;
    audit_note: string;
  }[])
    .map((r) => {
      const parsed = parseAuditNote(r.audit_note);
      return {
        projectId: Number(r.project_id),
        hours: r.approved_hours == null ? null : Number(r.approved_hours),
        technicalFeatures: parsed["TECHNICAL FEATURES"],
        notes: parsed["NOTES"],
        deflationReason: parsed["DEFLATION REASON"],
      };
    })
    .filter((ex) => ex.technicalFeatures || ex.notes);
  return pickStyleExamples(candidates, limit);
}

export interface ProjectNoteRow {
  id: number;
  project_id: number;
  author: string;
  body: string;
  image_url: string | null;
  created_at: string;
}

// Free-form internal notes reviewers leave on a project - not tied to a
// verdict, just context for whoever looks at it next (see
// 0195_project_notes.sql). Shown on both the project detail page and the
// review page.
export async function listProjectNotes(projectId: number): Promise<ProjectNoteRow[]> {
  const { data, error } = await db
    .from("project_notes")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("listProjectNotes", error.message);
    return [];
  }
  return (data ?? []) as ProjectNoteRow[];
}

// The first pass's structured audit note for one project, so the final
// reviewer's form can start from what the first reviewer already wrote
// instead of a blank page. Null when there isn't one (a re-reviewed project,
// or one force-advanced past fraud review without ever having a first pass).
export async function getFirstPassAuditNote(projectId: number): Promise<string | null> {
  const { data, error } = await db
    .from("review_audits")
    .select("audit_note")
    .eq("project_id", projectId)
    .like("verdict", "first_pass_%")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("getFirstPassAuditNote", error.message);
    return null;
  }
  return (data?.audit_note as string | undefined) ?? null;
}

export interface ReviewerStats {
  reviews: number;
  approved: number;
  firstPass: number;
  needsChanges: number;
  hoursApproved: number;
  avgSeconds: number;
  repoOpenRate: number;
  flagged: number;
  lastReview: string | null;
}

function emptyReviewerStats(): ReviewerStats {
  return {
    reviews: 0,
    approved: 0,
    firstPass: 0,
    needsChanges: 0,
    hoursApproved: 0,
    avgSeconds: 0,
    repoOpenRate: 0,
    flagged: 0,
    lastReview: null,
  };
}

// A verdict looks rushed if it took under a minute, or if it passed the
// project without the repo ever being opened.
export function auditFlags(a: {
  verdict: string;
  total_seconds: number;
  repo_opened: boolean;
}): string[] {
  const flags: string[] = [];
  if (a.total_seconds > 0 && a.total_seconds < 60) flags.push("under a minute");
  if (
    (a.verdict === "approved" || a.verdict === "first_pass_approved") &&
    !a.repo_opened
  )
    flags.push("repo never opened");
  return flags;
}

// Audits store the reviewer as "Name (SLACKID)" , aggregate per slack id in
// one query. This used to page every audit row out of Postgres.
export async function reviewerStatsBySlackId(): Promise<Map<string, ReviewerStats>> {
  try {
    const rows = (await sql`
      select
        coalesce(substring(reviewer from '\\(([^)]+)\\)\\s*$'), reviewer) as key,
        count(*)::int as reviews,
        count(*) filter (where verdict = 'approved')::int as approved,
        coalesce(sum(approved_hours) filter (where verdict = 'approved'), 0)::float8 as hours_approved,
        count(*) filter (where verdict = 'first_pass_approved')::int as first_pass,
        count(*) filter (where verdict = 'needs_changes')::int as needs_changes,
        coalesce(sum(total_seconds) filter (where total_seconds > 0), 0)::float8 as timed_total,
        count(*) filter (where total_seconds > 0)::int as timed_count,
        count(*) filter (where repo_opened)::int as repo_opened,
        count(*) filter (
          where (total_seconds > 0 and total_seconds < 60)
             or (verdict in ('approved', 'first_pass_approved') and not repo_opened)
        )::int as flagged,
        max(created_at) as last_review
      from review_audits
      group by 1
    `) as unknown as {
      key: string;
      reviews: number;
      approved: number;
      hours_approved: number;
      first_pass: number;
      needs_changes: number;
      timed_total: number;
      timed_count: number;
      repo_opened: number;
      flagged: number;
      last_review: string | Date | null;
    }[];
    const out = new Map<string, ReviewerStats>();
    for (const r of rows) {
      const s = emptyReviewerStats();
      s.reviews = Number(r.reviews) || 0;
      s.approved = Number(r.approved) || 0;
      s.hoursApproved = Number(r.hours_approved) || 0;
      s.firstPass = Number(r.first_pass) || 0;
      s.needsChanges = Number(r.needs_changes) || 0;
      s.avgSeconds = r.timed_count ? Math.round(Number(r.timed_total) / Number(r.timed_count)) : 0;
      s.repoOpenRate = s.reviews > 0 ? Number(r.repo_opened) / s.reviews : 0;
      s.flagged = Number(r.flagged) || 0;
      s.lastReview = r.last_review ? new Date(r.last_review).toISOString() : null;
      out.set(String(r.key), s);
    }
    return out;
  } catch (e) {
    console.error("reviewerStatsBySlackId", (e as Error).message);
    return new Map();
  }
}

export interface ReviewPayoutRow {
  id: number;
  project_id: number;
  reviewer: string;
  reviewer_slack_id: string;
  verdict: string;
  status: string;
  full_pixels: number;
  paid_pixels: number;
  cut_pct: number;
  cut_reason: string;
  credited: boolean;
  created_at: string;
  settled_at: string | null;
  project_name?: string;
}

// Pay a reviewer into their linked game account. The payout row records what's
// owed regardless of outcome , this just reports why crediting did or didn't
// happen, so the DM to the reviewer says the right thing: "no game account
// linked" is only true when it's actually true, not whenever the amount
// happens to round to 0 (a flat cut, or the base payout being 0 pre-decision).
export type CreditReviewerResult = "credited" | "no_account" | "nothing_to_credit";

export async function creditReviewerPixels(
  slackId: string,
  amount: number,
): Promise<CreditReviewerResult> {
  if (!slackId) return "no_account";
  const { data: user } = await db
    .from("users")
    .select("id")
    .eq("slack_id", slackId)
    .limit(1)
    .maybeSingle();
  if (!user?.id) return "no_account";
  if (amount <= 0) return "nothing_to_credit";
  const { error } = await db.rpc("adjust_user_pixels", {
    p_user_id: user.id,
    p_amount: amount,
    p_reason: "review_payout",
    p_created_by: "payout system",
  });
  if (error) {
    console.error("creditReviewerPixels", error.message);
    return "no_account";
  }
  return "credited";
}

// Takes back a reviewer payout that was already credited (the counterpart of
// creditReviewerPixels), leaving the reversal in the pixel ledger. Returns false
// when there's no linked account or the debit failed.
export async function debitReviewerPixels(slackId: string, amount: number): Promise<boolean> {
  if (!slackId || amount <= 0) return false;
  const { data: user } = await db
    .from("users")
    .select("id")
    .eq("slack_id", slackId)
    .limit(1)
    .maybeSingle();
  if (!user?.id) return false;
  const { error } = await db.rpc("adjust_user_pixels", {
    p_user_id: user.id,
    p_amount: -amount,
    p_reason: "review_payout_voided",
    p_created_by: "payout system",
  });
  if (error) {
    console.error("debitReviewerPixels", error.message);
    return false;
  }
  return true;
}

// Same shape as creditReviewerPixels above, for the flat fulfillment payout
// (see fulfillOrder in app/actions.ts) - a separate function (not a shared one
// with a reason param) matches how creditProjectPixels/creditReviewerPixels
// are already kept distinct in this file, one per payout kind.
export async function creditFulfillerPixels(
  slackId: string,
  amount: number,
): Promise<CreditReviewerResult> {
  if (!slackId) return "no_account";
  const { data: user } = await db
    .from("users")
    .select("id")
    .eq("slack_id", slackId)
    .limit(1)
    .maybeSingle();
  if (!user?.id) return "no_account";
  if (amount <= 0) return "nothing_to_credit";
  const { error } = await db.rpc("adjust_user_pixels", {
    p_user_id: user.id,
    p_amount: amount,
    p_reason: "fulfillment_payout",
    p_created_by: "payout system",
  });
  if (error) {
    console.error("creditFulfillerPixels", error.message);
    return "no_account";
  }
  return "credited";
}

export async function listReviewPayouts(
  reviewerSlackId?: string,
  limit = 200,
): Promise<ReviewPayoutRow[]> {
  let q = db
    .from("review_payouts")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (reviewerSlackId) q = q.eq("reviewer_slack_id", reviewerSlackId);
  const { data, error } = await q;
  if (error) {
    console.error("listReviewPayouts", error.message);
    return [];
  }
  const rows = (data ?? []) as ReviewPayoutRow[];
  const projectIds = [...new Set(rows.map((r) => r.project_id))];
  if (projectIds.length > 0) {
    const { data: projects } = await db
      .from("projects")
      .select("id, name")
      .in("id", projectIds);
    const names = new Map((projects ?? []).map((p) => [p.id as number, p.name as string]));
    for (const r of rows) r.project_name = names.get(r.project_id) ?? `#${r.project_id}`;
  }
  return rows;
}

export interface PayoutTotals {
  earnedPixels: number;
  paid: number;
  pending: number;
  cut: number;
}

export async function payoutTotalsBySlackId(): Promise<Map<string, PayoutTotals>> {
  const rows: { reviewer_slack_id: string; status: string; paid_pixels: number; cut_pct: number }[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await db
      .from("review_payouts")
      .select("reviewer_slack_id, status, paid_pixels, cut_pct")
      .range(from, from + page - 1);
    if (error) {
      console.error("payoutTotalsBySlackId", error.message);
      break;
    }
    rows.push(...((data ?? []) as typeof rows));
    if ((data ?? []).length < page) break;
  }
  const out = new Map<string, PayoutTotals>();
  for (const r of rows) {
    const t = out.get(r.reviewer_slack_id) ?? { earnedPixels: 0, paid: 0, pending: 0, cut: 0 };
    if (r.status === "paid") {
      t.paid++;
      t.earnedPixels += Number(r.paid_pixels) || 0;
      if ((Number(r.cut_pct) || 0) > 0) t.cut++;
    } else if (r.status === "pending") t.pending++;
    out.set(r.reviewer_slack_id, t);
  }
  return out;
}

export interface SidequestRow {
  id: number;
  name: string;
  region: string;
  npc: string;
  description: string;
  brief: string;
  reward: string;
  active: boolean;
  position: number;
  created_by: string;
  created_at: string;
  min_hours: number | null;
  prize_shop_item_id: number | null;
}

export async function listSidequests(): Promise<SidequestRow[]> {
  const { data, error } = await db
    .from("sidequests")
    .select("*")
    .order("position", { ascending: true })
    .order("id", { ascending: true });
  if (error) {
    console.error("listSidequests", error.message);
    return [];
  }
  return (data ?? []) as SidequestRow[];
}

// One row per NPC in the game world, mirroring the @export set on the client's
// scripts/npc.gd. The client spawns these at world load, so an NPC can be added
// or moved here without shipping a new game build.
export interface NpcRow {
  id: number;
  world: string;
  pos_x: number;
  pos_y: number;
  npc_name: string;
  skin: string;
  custom_hair: string;
  custom_sheet: string;
  dialogue: string;
  opens_projects: boolean;
  opens_explore: boolean;
  quest_project: boolean;
  faq: boolean;
  quest_trial: boolean;
  trial_checkin: boolean;
  sidequest_id: number | null;
  quest_offer: string;
  quest_done: string;
  trial_reminder: string;
  wanders: boolean;
  speed: number;
  wander_radius: number;
  min_wait: number;
  max_wait: number;
  active: boolean;
  sort_order: number;
  created_by: string;
  created_at: string;
}

export async function listNpcs(): Promise<NpcRow[]> {
  const { data, error } = await db
    .from("npcs")
    .select("*")
    .order("world", { ascending: true })
    .order("sort_order", { ascending: true })
    .order("id", { ascending: true });
  if (error) {
    console.error("listNpcs", error.message);
    return [];
  }
  return (data ?? []) as NpcRow[];
}

export interface PublicStats {
  players: number;
  approvedProjects: number;
  inReview: number;
  totalHours: number;
  pixelsCirculating: number;
  reviews: number;
  shipsSeries: GrowthPoint[];
}

// Aggregates safe to show on the public stats page , nothing personal.
// One aggregate query plus one grouped ships query; this used to page every
// approved project, every user's pixels and every ship date out of Postgres.
export async function publicStats(days = 30): Promise<PublicStats> {
  const zero = (): PublicStats => ({
    players: 0,
    approvedProjects: 0,
    inReview: 0,
    totalHours: 0,
    pixelsCirculating: 0,
    reviews: 0,
    shipsSeries: [],
  });
  try {
    const [metrics, ships] = await Promise.all([
      sql`
        select
          (select count(*) from users)::int as players,
          (select count(*) from projects
            where status = 'approved' and banned_at is null)::int as approved_projects,
          (select count(*) from projects
            where status in ('shipped', 'fraud_review', 'second_review')
              and archived_at is null and rejected_at is null and banned_at is null)::int as in_review,
          (select count(*) from review_audits)::int as reviews,
          (select coalesce(sum(
            case when approved_hours is not null then approved_hours
                 else coalesce(hackatime_seconds, 0) / 3600 end
          ), 0) from projects
            where status = 'approved' and banned_at is null)::float8 as total_hours,
          (select coalesce(sum(pixels), 0) from users)::float8 as pixels
      `,
      sql`
        with bounds as (
          select ((now() at time zone 'utc')::date - ${days - 1}::int) as start_day,
                 (now() at time zone 'utc')::date as end_day
        ),
        days as (
          select generate_series(b.start_day::timestamp, b.end_day::timestamp, interval '1 day')::date as day
          from bounds b
        ),
        daily as (
          select (shipped_at at time zone 'utc')::date as day, count(*)::int as added
          from projects
          where shipped_at is not null
          group by 1
        ),
        prior as (
          select coalesce(sum(d.added), 0)::int as n
          from daily d, bounds b
          where d.day < b.start_day
        )
        select to_char(days.day, 'YYYY-MM-DD') as date,
               coalesce(daily.added, 0)::int as added,
               (prior.n + sum(coalesce(daily.added, 0)) over (order by days.day))::int as total
        from days
        cross join prior
        left join daily on daily.day = days.day
        order by days.day
      `,
    ]);
    const m = (metrics[0] ?? {}) as Record<string, number | string>;
    return {
      players: Number(m.players) || 0,
      approvedProjects: Number(m.approved_projects) || 0,
      inReview: Number(m.in_review) || 0,
      reviews: Number(m.reviews) || 0,
      totalHours: Math.round((Number(m.total_hours) || 0) * 10) / 10,
      pixelsCirculating: Math.round(Number(m.pixels) || 0),
      shipsSeries: (ships as unknown as { date: string; added: number; total: number }[]).map((r) => ({
        date: r.date,
        added: Number(r.added) || 0,
        total: Number(r.total) || 0,
      })),
    };
  } catch (e) {
    console.error("publicStats", (e as Error).message);
    return zero();
  }
}

export interface GalleryProject {
  id: number;
  name: string;
  description: string;
  image_url: string;
  demo_url: string;
  approved_hours: number | null;
  owner: string;
}

export async function publicGallery(limit = 12): Promise<GalleryProject[]> {
  const { data, error } = await db
    .from("projects")
    // Public page: embed display_name ONLY (see lib/publicLabels.ts). Never
    // the legal-name column, contact details or Slack data.
    .select(`id, name, description, image_url, demo_url, approved_hours, users(${PUBLIC_USER_COLUMNS})`)
    .eq("status", "approved")
    .is("banned_at", null)
    .order("shipped_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("publicGallery", error.message);
    return [];
  }
  return (data ?? []).map((p) => ({
    id: p.id as number,
    name: p.name as string,
    description: (p.description as string) ?? "",
    image_url: (p.image_url as string) ?? "",
    demo_url: (p.demo_url as string) ?? "",
    approved_hours: p.approved_hours as number | null,
    owner: publicOwnerLabel(p.users as unknown as { display_name?: string | null } | null),
  }));
}

export interface DashEventRow {
  id: number;
  type: string;
  name: string;
  config: Record<string, unknown>;
  starts_at: string;
  ends_at: string;
  created_by: string;
  stopped_at: string | null;
  created_at: string;
}

export const EVENT_TYPES: Record<string, string> = {
  bounty: "Bounty",
  community_goal: "Community Goal",
  mystery_merchant: "Mystery Merchant",
  review_blitz: "Review Blitz",
  leaderboard_sprint: "Leaderboard Sprint",
};

export async function listEvents(limit = 100): Promise<DashEventRow[]> {
  const { data, error } = await db
    .from("events")
    .select("*")
    .order("starts_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listEvents", error.message);
    return [];
  }
  return (data ?? []) as DashEventRow[];
}

export async function activeDashEvents(types?: string[]): Promise<DashEventRow[]> {
  const now = new Date().toISOString();
  let q = db
    .from("events")
    .select("*")
    .lte("starts_at", now)
    .gt("ends_at", now)
    .is("stopped_at", null);
  if (types && types.length > 0) q = q.in("type", types);
  const { data, error } = await q;
  if (error) {
    console.error("activeDashEvents", error.message);
    return [];
  }
  return (data ?? []) as DashEventRow[];
}

export interface ReviewPayoutSettings {
  approvedPixels: number;
  needsChangesPixels: number;
  updatedBy: string;
  updatedAt: string;
}

// Single-row settings table (id=1, seeded by migration 0162), replacing what
// used to be a hardcoded PAYOUT_PIXELS constant - lets an owner change
// how many pixels a review earns (separately for an approval vs a "request
// changes" verdict) without a code change/redeploy for a particular event or
// review push.
export async function getReviewPayoutSettings(): Promise<ReviewPayoutSettings> {
  const { data, error } = await db
    .from("review_payout_settings")
    .select("approved_pixels, needs_changes_pixels, updated_by, updated_at")
    .eq("id", 1)
    .maybeSingle();
  if (error) console.error("getReviewPayoutSettings", error.message);
  return {
    approvedPixels: Number(data?.approved_pixels) || 0,
    needsChangesPixels: Number(data?.needs_changes_pixels) || 0,
    updatedBy: (data?.updated_by as string) ?? "",
    updatedAt: (data?.updated_at as string) ?? "",
  };
}

export async function communityGoalShipCount(ev: DashEventRow): Promise<number> {
  let q = db
    .from("projects")
    .select("id", { count: "exact", head: true })
    .gte("shipped_at", ev.starts_at)
    .lt("shipped_at", ev.ends_at)
    .is("archived_at", null)
    .is("banned_at", null);
  const projectType = String(ev.config.projectType ?? "");
  if (projectType) q = q.eq("project_type", projectType);
  const { count, error } = await q;
  if (error) {
    console.error("communityGoalShipCount", error.message);
    return 0;
  }
  return count ?? 0;
}

export async function bountyClaimCount(eventId: number): Promise<number> {
  const { count, error } = await db
    .from("bounty_claims")
    .select("id", { count: "exact", head: true })
    .eq("event_id", eventId);
  if (error) {
    console.error("bountyClaimCount", error.message);
    return 0;
  }
  return count ?? 0;
}

export interface InvoiceRow {
  slackId: string;
  reviewer: string;
  payouts: number;
  fullPixels: number;
  paidPixels: number;
  cuts: number;
  uncredited: number;
}

// Per-reviewer payout totals for one calendar month , the numbers whoever
// settles real money needs. Only settled ('paid') payouts count; dollars are
// paidPixels * config.economy.pixelValueUsd.
export async function payoutInvoice(monthStart: Date, monthEnd: Date): Promise<InvoiceRow[]> {
  const rows: {
    reviewer: string;
    reviewer_slack_id: string;
    full_pixels: number;
    paid_pixels: number;
    cut_pct: number;
    credited: boolean;
  }[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await db
      .from("review_payouts")
      .select("reviewer, reviewer_slack_id, full_pixels, paid_pixels, cut_pct, credited")
      .eq("status", "paid")
      .gte("settled_at", monthStart.toISOString())
      .lt("settled_at", monthEnd.toISOString())
      .range(from, from + page - 1);
    if (error) {
      console.error("payoutInvoice", error.message);
      break;
    }
    rows.push(...((data ?? []) as typeof rows));
    if ((data ?? []).length < page) break;
  }
  const out = new Map<string, InvoiceRow>();
  for (const r of rows) {
    const inv = out.get(r.reviewer_slack_id) ?? {
      slackId: r.reviewer_slack_id,
      reviewer: r.reviewer.replace(/\s*\([^)]*\)\s*$/, "") || r.reviewer_slack_id,
      payouts: 0,
      fullPixels: 0,
      paidPixels: 0,
      cuts: 0,
      uncredited: 0,
    };
    inv.payouts++;
    inv.fullPixels += Number(r.full_pixels) || 0;
    inv.paidPixels += Number(r.paid_pixels) || 0;
    if ((Number(r.cut_pct) || 0) > 0) inv.cuts++;
    if (!r.credited) inv.uncredited++;
    out.set(r.reviewer_slack_id, inv);
  }
  return [...out.values()].sort((a, b) => b.paidPixels - a.paidPixels);
}

export interface PixelTxRow {
  id: number;
  user_id: string;
  project_id: number | null;
  amount: number;
  hours: number;
  reason: string;
  created_by: string;
  created_at: string;
  player_name: string;
  project_name: string | null;
}

// The actual total sitting in every wallet right now - NOT derived from
// summing the ledger (pixel_transactions), which can silently drift from real
// balances whenever a manual adjustment's logged delta doesn't exactly match
// what it changed the balance to (seen in practice: two accounts alone were
// off by hundreds of pixels from old, unrelated manual corrections). Reads
// users.pixels directly so "Net in wallets" means what it says.
export async function totalWalletPixels(): Promise<number> {
  const { data, error } = await db.from("users").select("pixels");
  if (error) {
    console.error("totalWalletPixels", error.message);
    return 0;
  }
  return (data ?? []).reduce((s, u) => s + (Number(u.pixels) || 0), 0);
}

export interface ShopLockedOutStats {
  // Players whose balance is below the cheapest item they could buy.
  players: number;
  // Pixels those players hold. Negative balances count as 0 so a debt does
  // not hide what the stuck players actually own.
  pixels: number;
  // Cheapest buyable item price across the shop, for the card's caption.
  floor: number;
}

// Players who cannot afford anything real in the shop right now: balance under
// the cheapest active, public item in their own region (falls back to the
// cheapest item anywhere if their region has none). The 10 px "Nothing" joke
// item is ignored, so the floor is the cheapest actual item.
export async function shopLockedOutStats(): Promise<ShopLockedOutStats> {
  try {
    const rows = await sql<{ players: number; pixels: number; floor: number | null }[]>`
      with regional as (
        select region, min(price) as floor
          from shop_items
         where active and reserved_user_id is null and price > 0
           and lower(name) <> 'nothing'
         group by region
      ),
      global as (
        select min(price) as floor
          from shop_items
         where active and reserved_user_id is null and price > 0
           and lower(name) <> 'nothing'
      )
      select count(*)::int as players,
             coalesce(sum(greatest(u.pixels, 0)), 0)::float8 as pixels,
             (select floor from global)::int as floor
        from users u
        left join regional r on r.region = u.region
       where u.pixels < coalesce(r.floor, (select floor from global))`;
    const r = rows[0];
    return {
      players: Number(r?.players) || 0,
      pixels: Number(r?.pixels) || 0,
      floor: Number(r?.floor) || 0,
    };
  } catch (e) {
    console.error("shopLockedOutStats", (e as Error).message);
    return { players: 0, pixels: 0, floor: 0 };
  }
}

// The pixel ledger, newest first: every credit (and, later, spend). amount is
// signed , positive is pixels given out, negative is spent.
export async function listPixelTransactions(limit = 1000): Promise<PixelTxRow[]> {
  const { data, error } = await db
    .from("pixel_transactions")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listPixelTransactions", error.message);
    return [];
  }
  const rows = (data ?? []) as PixelTxRow[];
  const userIds = [...new Set(rows.map((r) => r.user_id))];
  const projectIds = [
    ...new Set(rows.map((r) => r.project_id).filter((x): x is number => x != null)),
  ];
  const [users, projects] = await Promise.all([
    userIds.length > 0
      ? db.from("users").select("id, display_name, real_name").in("id", userIds)
      : Promise.resolve({ data: [] }),
    projectIds.length > 0
      ? db.from("projects").select("id, name").in("id", projectIds)
      : Promise.resolve({ data: [] }),
  ]);
  const names = new Map((users.data ?? []).map((u) => [u.id as string, (u.real_name || u.display_name) as string]));
  const pnames = new Map((projects.data ?? []).map((p) => [p.id as number, p.name as string]));
  for (const r of rows) {
    r.player_name = names.get(r.user_id) ?? r.user_id;
    r.project_name = r.project_id != null ? (pnames.get(r.project_id) ?? `#${r.project_id}`) : null;
  }
  return rows;
}

export interface PixelSourceRow {
  reason: string;
  amount: number;
  count: number;
}

// Net and movement count per reason across one player's whole ledger. Grouped
// in SQL so the player page can show an exact source overview without loading
// a long transaction history. Returns [] if the ledger is unavailable, so the
// page still renders.
export async function pixelSourcesForUser(userId: string): Promise<PixelSourceRow[]> {
  try {
    const rows = await sql<{ reason: string; amount: string | number; count: string | number }[]>`
      select reason,
             coalesce(sum(amount), 0)::float8 as amount,
             count(*)::int as count
        from pixel_transactions
       where user_id = ${userId}
       group by reason`;
    return rows.map((r) => ({
      reason: String(r.reason ?? ""),
      amount: Number(r.amount) || 0,
      count: Number(r.count) || 0,
    }));
  } catch (e) {
    console.error("pixelSourcesForUser", (e as Error).message);
    return [];
  }
}

export interface ReportContextLine {
  name: string;
  text: string;
}

export interface ReportRow {
  id: number;
  reporter_id: string;
  target_id: string;
  reason: string;
  context: ReportContextLine[];
  scene: string;
  status: string;
  handled_by: string;
  handled_at: string | null;
  created_at: string;
  anonymous: boolean;
  ai_verdict: string;
  ai_summary: string;
  ai_score: number | null;
  ai_at: string | null;
  reporter_name: string;
  target_name: string;
  target_slack: string | null;
}

// reports has two FKs to users (reporter + target), so names are resolved in a
// second query rather than an embed.
async function hydrateReports(rows: ReportRow[]): Promise<ReportRow[]> {
  const ids = [...new Set(rows.flatMap((r) => [r.reporter_id, r.target_id]))];
  const users = ids.length
    ? await db.from("users").select("id, display_name, real_name, slack_id").in("id", ids)
    : { data: [] };
  const names = new Map(
    (users.data ?? []).map((u) => [u.id as string, u as { display_name: string; real_name: string; slack_id: string | null }]),
  );
  for (const r of rows) {
    if (!Array.isArray(r.context)) r.context = [];
    r.reporter_name = playerLabel(names.get(r.reporter_id), r.reporter_id);
    r.target_name = playerLabel(names.get(r.target_id), r.target_id);
    r.target_slack = names.get(r.target_id)?.slack_id ?? null;
  }
  return rows;
}

// Player reports, newest first.
export async function listReports(limit = 500): Promise<ReportRow[]> {
  const { data, error } = await db
    .from("reports")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listReports", error.message);
    return [];
  }
  return hydrateReports((data ?? []) as ReportRow[]);
}

// Reports filed against one player, newest first , for their profile page.
export async function listReportsAgainst(targetId: string, limit = 50): Promise<ReportRow[]> {
  const { data, error } = await db
    .from("reports")
    .select("*")
    .eq("target_id", targetId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listReportsAgainst", error.message);
    return [];
  }
  return hydrateReports((data ?? []) as ReportRow[]);
}

// How many reports a target has received and a reporter has filed , used to
// flag repeat-reported players and to deanonymize serial reporters.
export async function reportCounts(
  targetId: string,
  reporterId: string,
): Promise<{ againstTarget: number; byReporter: number }> {
  const [t, r] = await Promise.all([
    db.from("reports").select("id", { count: "exact", head: true }).eq("target_id", targetId),
    db.from("reports").select("id", { count: "exact", head: true }).eq("reporter_id", reporterId),
  ]);
  return { againstTarget: t.count ?? 0, byReporter: r.count ?? 0 };
}

export async function getReport(id: number): Promise<ReportRow | null> {
  const { data, error } = await db.from("reports").select("*").eq("id", id).single();
  if (error || !data) return null;
  const [row] = await hydrateReports([data as ReportRow]);
  return row ?? null;
}

export interface ChatLogRow {
  id: number;
  display_name: string;
  text: string;
  scene: string;
  created_at: string;
}

// A player's stored chat over the last `hours`, newest first , the evidence
// for a report.
export async function listChatFor(userId: string, hours = 10): Promise<ChatLogRow[]> {
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  const { data, error } = await db
    .from("chat_messages")
    .select("id, display_name, text, scene, created_at")
    .eq("user_id", userId)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) {
    console.error("listChatFor", error.message);
    return [];
  }
  return (data ?? []) as ChatLogRow[];
}

// Helpers manage the support/ticket queue. Shared with the Pixorpheus bot,
// which reads/writes the same `helpers` table (slack_user_id PK) via its
// /pixl-addhelper etc. commands.
export interface HelperRow {
  slack_user_id: string;
  created_at: string;
}

// Fail closed: a lookup error means "not a helper", never a free pass.
export async function isHelperId(slackId: string): Promise<boolean> {
  const { data, error } = await db
    .from("helpers")
    .select("slack_user_id")
    .eq("slack_user_id", slackId)
    .maybeSingle();
  if (error) {
    console.error("isHelperId", error.message);
    return false;
  }
  return !!data;
}

export async function listHelpers(): Promise<HelperRow[]> {
  const { data, error } = await db
    .from("helpers")
    .select("*")
    .order("created_at", { ascending: true });
  if (error) {
    console.error("listHelpers", error.message);
    return [];
  }
  return (data ?? []) as HelperRow[];
}

export async function addHelper(slackId: string): Promise<void> {
  const { error } = await db
    .from("helpers")
    .upsert({ slack_user_id: slackId }, { onConflict: "slack_user_id" });
  if (error) console.error("addHelper", error.message);
  clearAccessFactsCache(slackId);
}

export async function removeHelper(slackId: string): Promise<void> {
  const { error } = await db.from("helpers").delete().eq("slack_user_id", slackId);
  if (error) console.error("removeHelper", error.message);
  clearAccessFactsCache(slackId);
}

// Fulfillers work the shop-order queue. Same shape as the `helpers` table,
// just a separate allow-list since working tickets and working orders are
// different jobs.
export interface FulfillerRow {
  slack_user_id: string;
  created_at: string;
}

export async function isFulfillerId(slackId: string): Promise<boolean> {
  const { data, error } = await db
    .from("fulfillers")
    .select("slack_user_id")
    .eq("slack_user_id", slackId)
    .maybeSingle();
  if (error) {
    console.error("isFulfillerId", error.message);
    return false;
  }
  return !!data;
}

export async function listFulfillerIds(): Promise<string[]> {
  const { data, error } = await db.from("fulfillers").select("slack_user_id");
  if (error) {
    console.error("listFulfillerIds", error.message);
    return [];
  }
  return (data ?? []).map((r) => r.slack_user_id as string);
}

export async function listFulfillers(): Promise<FulfillerRow[]> {
  const { data, error } = await db
    .from("fulfillers")
    .select("*")
    .order("created_at", { ascending: true });
  if (error) {
    console.error("listFulfillers", error.message);
    return [];
  }
  return (data ?? []) as FulfillerRow[];
}

export async function addFulfiller(slackId: string): Promise<void> {
  const { error } = await db
    .from("fulfillers")
    .upsert({ slack_user_id: slackId }, { onConflict: "slack_user_id" });
  if (error) console.error("addFulfiller", error.message);
  clearAccessFactsCache(slackId);
}

export async function removeFulfiller(slackId: string): Promise<void> {
  const { error } = await db.from("fulfillers").delete().eq("slack_user_id", slackId);
  if (error) console.error("removeFulfiller", error.message);
  clearAccessFactsCache(slackId);
}

export interface FulfillerStats {
  claimed: number;
  shipped: number;
  done: number;
  inQueue: number;
  avgShipSeconds: number;
  lastActivity: string | null;
  // Lifetime fulfillment_pixels_paid actually paid (see creditFulfillerPixels
  // and fulfillOrder in app/actions.ts) - the leaderboard tab on /fulfillment
  // sorts by this.
  pixelsEarned: number;
}

export interface ShopEconomySummary {
  // Pixels players redeemed for orders that have actually been fulfilled -
  // same cohort as totalActualCostUsd below (already quantity-inclusive, see
  // v_price in buy_shop_item), not every order ever placed. Orders still
  // sitting in New/Ordered aren't counted on either side yet.
  totalPx: number;
  // Real dollars actually spent fulfilling those same orders - only orders
  // that have reached "credited" or later carry an actual_cost_usd (see
  // fulfillOrder in app/actions.ts), which is what defines the cohort.
  totalActualCostUsd: number;
  // How many orders both totals above are drawn from.
  ordersWithCost: number;
}

// Backs the fulfillment page's "how much we won overall" summary - pixels
// redeemed (in px and $) vs. real dollars spent fulfilling them, both scoped
// to the same fulfilled-orders cohort so it's an apples-to-apples
// comparison. Done as a Postgres aggregate (shop_economy_summary(), see
// drizzle/0193_shop_economy_summary_fulfilled_only.sql) rather than pulling
// every shop_orders row over the wire, since the table only grows over time.
export async function shopEconomySummary(): Promise<ShopEconomySummary> {
  // shop_economy_summary() returns a 3-column table, so pgCompat's rpc()
  // hands back the raw row array rather than unwrapping a scalar - it's
  // always exactly one row (a bare aggregate with no GROUP BY).
  const { data, error } = await db.rpc<
    { total_px: number | string; total_actual_cost_usd: number | string; orders_with_cost: number | string }[]
  >("shop_economy_summary");
  const row = data?.[0];
  if (error || !row) {
    if (error) console.error("shopEconomySummary", error.message);
    return { totalPx: 0, totalActualCostUsd: 0, ordersWithCost: 0 };
  }
  return {
    totalPx: Number(row.total_px) || 0,
    totalActualCostUsd: Number(row.total_actual_cost_usd) || 0,
    ordersWithCost: Number(row.orders_with_cost) || 0,
  };
}

// Per-fulfiller order stats, keyed by claimed_by_slack , mirrors
// reviewerStatsBySlackId's shape (one query, grouped client-side) so the
// /fulfillers/[id] page can reuse the same Stat-card pattern as /reviewers/[id],
// and the Leaderboard tab on /fulfillment can rank by pixelsEarned.
export async function fulfillerStatsBySlackId(): Promise<Map<string, FulfillerStats>> {
  const { data, error } = await db
    .from("shop_orders")
    .select("claimed_by_slack, status, claimed_at, shipped_at, done_at, fulfillment_pixels_paid")
    .not("claimed_by_slack", "is", null)
    .neq("claimed_by_slack", "");
  if (error) {
    console.error("fulfillerStatsBySlackId", error.message);
    return new Map();
  }
  const out = new Map<
    string,
    FulfillerStats & { _shipSecondsSum: number; _shipSecondsCount: number }
  >();
  for (const r of data ?? []) {
    const slack = r.claimed_by_slack as string;
    const s = out.get(slack) ?? {
      claimed: 0,
      shipped: 0,
      done: 0,
      inQueue: 0,
      avgShipSeconds: 0,
      lastActivity: null,
      pixelsEarned: 0,
      _shipSecondsSum: 0,
      _shipSecondsCount: 0,
    };
    s.claimed += 1;
    if (r.status === "shipped" || r.status === "done") s.shipped += 1;
    if (r.status === "done") s.done += 1;
    if (r.status === "claimed" || r.status === "ordered" || r.status === "credited") s.inQueue += 1;
    s.pixelsEarned += Number(r.fulfillment_pixels_paid) || 0;
    if (r.claimed_at && r.shipped_at) {
      const secs = (new Date(r.shipped_at).getTime() - new Date(r.claimed_at).getTime()) / 1000;
      if (secs > 0) {
        s._shipSecondsSum += secs;
        s._shipSecondsCount += 1;
      }
    }
    const latest = r.done_at ?? r.shipped_at ?? r.claimed_at;
    if (latest && (!s.lastActivity || latest > s.lastActivity)) s.lastActivity = latest;
    out.set(slack, s);
  }
  const result = new Map<string, FulfillerStats>();
  for (const [slack, s] of out) {
    result.set(slack, {
      claimed: s.claimed,
      shipped: s.shipped,
      done: s.done,
      inQueue: s.inQueue,
      avgShipSeconds: s._shipSecondsCount > 0 ? Math.round(s._shipSecondsSum / s._shipSecondsCount) : 0,
      lastActivity: s.lastActivity,
      pixelsEarned: s.pixelsEarned,
    });
  }
  return result;
}

export async function countOpenReports(): Promise<number> {
  const { count, error } = await db
    .from("reports")
    .select("id", { count: "exact", head: true })
    .eq("status", "open");
  if (error) return 0;
  return count ?? 0;
}

export { SHOP_REGIONS, SHOP_REGION_LABELS } from "./shopRegions";
export type { ShopRegion } from "./shopRegions";
import type { ShopRegion } from "./shopRegions";
export { SHOP_CATEGORIES, SHOP_CATEGORY_LABELS } from "./shopCategories";
import type { ShopCategory } from "./shopCategories";
export type { ShopCategory } from "./shopCategories";

export interface ShopItemRow {
  id: number;
  name: string;
  description: string;
  price: number;
  image_url: string;
  options: string[];
  active: boolean;
  position: number;
  created_by: string;
  created_at: string;
  region: ShopRegion;
  unlock_xp: number;
  category: ShopCategory;
  // Sidequest ids that unlock this item; empty = not trial-gated. Comes back as
  // strings from the bigint[] column, so normalize with Number() when comparing.
  unlock_trial_ids: (number | string)[];
  // A manual, non-Trial lock an admin can set/clear directly (see
  // updateShopItem in app/actions.ts). lock_note is shown to players in place
  // of the "ship this Trial" copy when this is what's locking the item.
  manual_locked: boolean;
  lock_note: string;
  // Counting gate: locked until the player has at least one un-spent Beacon
  // project (projects.is_peak) - see availableBeaconUnlocks in
  // apps/server/src/routes/shop.ts. Item-wide, propagated like manual_locked.
  beacon_locked: boolean;
  // Sale percentage off every price component (base + config choices) for
  // this region's row, 0 = no sale - see updateShopItem / updateShopItemPrices
  // in app/actions.ts and buy_shop_item, which applies the exact same rounding
  // so the displayed and charged price always match.
  discount_percent: number;
  // Optional end of the sale (timestamptz). Null = runs until cleared; once
  // past, buy_shop_item charges full price and the shop hides the discount.
  discount_ends_at: string | null;
  // Set on a personal item (created for one specific player, see
  // createPersonalShopItem in app/actions.ts and drizzle/0212). Those are kept
  // out of every normal catalog listing and managed from their own section.
  reserved_user_id?: string | null;
  // Where this row's price was sourced from (a retailer product page, a
  // regional storefront, ...) - see updateShopItemRegionDetails in
  // app/actions.ts and the /shop-detail page. Empty string = not set.
  price_source_url: string;
  // Fulfiller-facing second place to buy from (dashboard only). Null = none.
  alt_source_url?: string | null;
  // Present only for configurator-style items (Framework laptops, Huawei
  // tablets, ...) built via a one-off migration - see 0058_shop_item_configurator.sql.
  config_options: {
    base_price?: number;
    reference_url?: string;
    groups?: { name: string; type: string; choices: { label: string; price: number }[] }[];
  } | null;
}

export interface ShopOptionStockRow {
  choice: string;
  total: number;
  remaining: number;
}

// Per-item, per-choice stock pools (e.g. 15 "Ridit" Signed Org Photos),
// keyed by item id. Items with no pool just aren't in the returned map.
// Reads gracefully as empty before migration 0093 is applied.
export async function listShopOptionStock(itemIds: number[]): Promise<Map<number, ShopOptionStockRow[]>> {
  const map = new Map<number, ShopOptionStockRow[]>();
  if (!itemIds.length) return map;
  const { data, error } = await db
    .from("shop_option_stock")
    .select("item_id, choice, total, remaining")
    .in("item_id", itemIds);
  if (error || !data) return map;
  for (const row of data as { item_id: number; choice: string; total: number; remaining: number }[]) {
    const list = map.get(row.item_id) ?? [];
    list.push({ choice: row.choice, total: row.total, remaining: row.remaining });
    map.set(row.item_id, list);
  }
  return map;
}

// Omit `region` to get every item across all regions (used by the events
// merchant picker, which isn't region-scoped).
export async function listShopItems(region?: ShopRegion): Promise<ShopItemRow[]> {
  // Personal items belong to one player and have their own section, they must
  // not show up as (or be edited like) a catalog item in any region.
  let query = db.from("shop_items").select("*").is("reserved_user_id", null);
  if (region) query = query.eq("region", region);
  const { data, error } = await query
    .order("position", { ascending: true })
    .order("id", { ascending: true });
  if (error) {
    console.error("listShopItems", error.message);
    return [];
  }
  return (data ?? []) as ShopItemRow[];
}

export interface PersonalShopItem extends ShopItemRow {
  owner: { id: string; display_name: string | null; slack_id: string | null } | null;
  // The live (non-cancelled) order for this item, if the player already bought
  // it. A personal item can only be bought once.
  purchase: { order_id: number; status: string; created_at: string } | null;
}

// Items created for one specific player (reserved_user_id), newest first, with
// who they are for and whether the player has already bought them.
export async function listPersonalShopItems(): Promise<PersonalShopItem[]> {
  const { data, error } = await db
    .from("shop_items")
    .select("*")
    .not("reserved_user_id", "is", null)
    .order("id", { ascending: false });
  if (error) {
    console.error("listPersonalShopItems", error.message);
    return [];
  }
  const items = (data ?? []) as ShopItemRow[];
  if (items.length === 0) return [];

  const userIds = [...new Set(items.map((i) => String(i.reserved_user_id)))];
  const itemIds = items.map((i) => i.id);
  const [{ data: users }, { data: orders }] = await Promise.all([
    db.from("users").select("id, display_name, slack_id").in("id", userIds),
    db
      .from("shop_orders")
      .select("id, item_id, status, created_at")
      .in("item_id", itemIds)
      .neq("status", "cancelled")
      .order("id", { ascending: false }),
  ]);
  const ownerById = new Map(
    ((users ?? []) as { id: string; display_name: string | null; slack_id: string | null }[]).map((u) => [u.id, u]),
  );
  const purchaseByItem = new Map<number, PersonalShopItem["purchase"]>();
  for (const o of (orders ?? []) as { id: number; item_id: number; status: string; created_at: string }[]) {
    if (!purchaseByItem.has(o.item_id))
      purchaseByItem.set(o.item_id, { order_id: o.id, status: o.status, created_at: o.created_at });
  }
  return items.map((i) => ({
    ...i,
    owner: ownerById.get(String(i.reserved_user_id)) ?? null,
    purchase: purchaseByItem.get(i.id) ?? null,
  }));
}

// The visible item pipeline is three steps (New -> Claimed -> Fulfilled); the
// stored statuses still include the legacy ordered/credited/shipped states.
export type OrderStatus =
  | "pending"
  | "claimed"
  | "ordered"
  | "credited"
  | "shipped"
  | "done"
  | "cancelled";

export interface ShopOrderRow {
  id: number;
  user_id: string;
  item_id: number | null;
  item_name: string;
  option: string;
  price: number;
  quantity: number;
  status: OrderStatus;
  note: string;
  buyer_note: string;
  stock_choice: string;
  created_at: string;
  fulfilled_at: string | null;
  fulfilled_by: string;
  // Pipeline: the one fulfiller who owns the order once it's claimed, plus a
  // stamp per stage and the shipment tracking number DM'd to the buyer.
  claimed_by: string;
  claimed_by_slack: string;
  claimed_at: string | null;
  ordered_at: string | null;
  credited_at: string | null;
  shipped_at: string | null;
  done_at: string | null;
  tracking: string;
  // The HCB (hcb.hackclub.com) transaction or grant the order was actually
  // paid from - required to claim an order (see claimOrder in
  // app/actions.ts), so every fulfilled order has a paper trail.
  hcb_link: string;
  // Flat pixel payout to the fulfiller for actually fulfilling this order (see
  // settleItemFulfillment in lib/fulfillmentShip.ts). 0 = not yet
  // paid - stores the exact amount, not just a boolean, so a future rate
  // change never makes an already-paid order's history ambiguous. Unfulfilling
  // an order keeps this (the payout is never clawed back) and a later
  // fulfillment adds to it, so it is the running total across every attempt.
  fulfillment_pixels_paid: number;
  // What it actually cost, in real dollars - distinct from `price` (pixels)
  // and the derived USD "budget" (a ceiling, not the real spend). Null until
  // recorded; editable at any post-claim stage, including done, via
  // updateOrderFulfillmentInfo in app/actions.ts.
  actual_cost_usd: number | null;
  // Over-budget flag: the item can't be sourced for what the player's pixels
  // are worth, so it's parked for an owner instead of ordered.
  flagged_at: string | null;
  flagged_by: string;
  flag_note: string;
  player_name: string;
  // The in-game display name only (never real_name) - what the fulfillment
  // list shows for orders whose buyer details the viewer may not see.
  player_display_name: string;
  player_slack: string | null;
  // The item's own price_source_url (see shop_items, resolved via item_id) at
  // the time this order was listed - the last URL a fulfiller actually bought
  // this item/region from, kept fresh by fulfillOrder/
  // updateOrderFulfillmentInfo in app/actions.ts so the next fulfiller has a
  // known-working link instead of hunting for one. Only populated by
  // listShopOrders (the fulfillment page's query); null elsewhere.
  item_source_url: string | null;
  item_alt_source_url?: string | null;
  item_image_url?: string | null;
  // The shop item's description, used to read a grant's round dollar face
  // value ("A stackable $10 grant..."). Only populated by listShopOrders.
  item_description?: string | null;
  item_category?: ShopCategory | null;
  // The shop item is a Beacon reward, so this order spent one of the player's
  // Beacon unlocks. Fulfilment treats it like any other order; the badge is
  // just context for why the player could claim it.
  item_beacon_locked?: boolean | null;
  // A fulfiller converted this one order to the grant flow (migration 0240).
  // An order is a grant if this is set OR its item category is "grants": use
  // isGrantOrder in lib/fulfillmentGrant.ts, never read this alone.
  is_grant?: boolean | null;
  // An unfulfilled order can be pushed back onto the normal item flow even
  // when its item is in the grants category (migration 0245). is_grant still
  // wins; use isGrantOrder rather than reading this directly.
  item_flow?: boolean | null;
}

// Resolve the player name, Slack id and shop item metadata every order list
// needs. Shared by the fulfillment queue and the player page so both render
// the same row shape.
async function hydrateShopOrderRows(rows: ShopOrderRow[]): Promise<ShopOrderRow[]> {
  if (rows.length === 0) return rows;
  const ids = [...new Set(rows.map((r) => r.user_id))];
  const users = ids.length
    ? await db.from("users").select("id, display_name, real_name, slack_id").in("id", ids)
    : { data: [] };
  const names = new Map(
    (users.data ?? []).map((u) => [u.id as string, u as { display_name: string; real_name: string; slack_id: string | null }]),
  );
  const itemIds = [...new Set(rows.map((r) => r.item_id).filter((id): id is number => id != null))];
  const items = itemIds.length
    ? await db
        .from("shop_items")
        .select("id, price_source_url, alt_source_url, image_url, category, beacon_locked, description")
        .in("id", itemIds)
    : { data: [] };
  const itemInfo = new Map(
    (items.data ?? []).map((i) => [
      i.id as number,
      {
        source: (i.price_source_url as string | null) ?? null,
        altSource: (i.alt_source_url as string | null) || null,
        image: (i.image_url as string | null) || null,
        category: (i.category as ShopCategory | null) ?? null,
        beaconLocked: Boolean(i.beacon_locked),
        description: (i.description as string | null) ?? null,
      },
    ]),
  );
  for (const r of rows) {
    r.player_name = playerLabel(names.get(r.user_id), r.user_id);
    r.player_display_name = (names.get(r.user_id)?.display_name ?? "").trim() || "Player";
    r.player_slack = names.get(r.user_id)?.slack_id ?? null;
    const info = r.item_id != null ? itemInfo.get(r.item_id) : undefined;
    r.item_source_url = info?.source ?? null;
    r.item_alt_source_url = info?.altSource ?? null;
    r.item_image_url = info?.image ?? null;
    r.item_category = info?.category ?? null;
    r.item_beacon_locked = info?.beaconLocked ?? false;
    r.item_description = info?.description ?? null;
  }
  return rows;
}

// Shop orders players placed with pixels, newest first. Player name + Slack are
// resolved in a follow-up query so the team can reach out about delivery.
export async function listShopOrders(
  status?: string,
  limit = 500,
  opts: OrderSearchOptions & { search?: string } = {},
): Promise<ShopOrderRow[]> {
  let rows: ShopOrderRow[];
  if (opts.search?.trim() || (opts.filters && hasDbFilters(opts.filters))) {
    try {
      rows = [...await searchShopOrders(status, opts.search ?? "", limit, opts)] as ShopOrderRow[];
    } catch (e) {
      console.error("searchShopOrders", e);
      return [];
    }
  } else {
    let q = db.from("shop_orders").select("*");
    if (status === "flagged") q = q.not("flagged_at", "is", null);
    else if (status) q = q.eq("status", status);
    if (opts.stages?.length) q = q.in("status", opts.stages);
    if (opts.claimedBySlack) q = q.eq("claimed_by_slack", opts.claimedBySlack);
    const from = Math.max(0, opts.offset ?? 0);
    const { data, error } = await q.order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, from + limit - 1);
    if (error) {
      console.error("listShopOrders", error.message);
      return [];
    }
    rows = (data ?? []) as ShopOrderRow[];
  }
  return hydrateShopOrderRows(rows);
}

// Every shop order one player placed, newest first, for the player page. The
// player page already knows the buyer, but hydration keeps the row shape
// identical to the fulfillment queue (item type, beacon lock, source URL).
export async function listShopOrdersForUser(userId: string, limit = 100): Promise<ShopOrderRow[]> {
  const { data, error } = await db
    .from("shop_orders")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listShopOrdersForUser", error.message);
    return [];
  }
  return hydrateShopOrderRows((data ?? []) as ShopOrderRow[]);
}

// Orders that still need a real HCB card grant: grant-category or converted
// grant orders, plus project hardware funding orders (item_id null, named with
// FUNDING_ORDER_PREFIX). Used by /fulfillment/grants and its CSV download.
// Buyer emails are NOT included here; they are decrypted separately, owner-only.
export async function listGrantOrdersForExport(statuses: string[]): Promise<ShopOrderRow[]> {
  const rows = await listShopOrders(undefined, 1000, { stages: statuses });
  return rows
    .filter((o) => isGrantOrder(o) || o.item_name.startsWith(FUNDING_ORDER_PREFIX))
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

export interface OrderUnfulfillmentRow {
  id: number;
  order_id: number;
  fulfillment_kind: "grant" | "item";
  fulfilled_at: string | null;
  fulfilled_by: string;
  fulfilled_by_slack: string;
  hcb_link: string;
  tracking: string;
  actual_cost_usd: number | string | null;
  pixels_paid: number;
  unfulfilled_at: string;
  unfulfilled_by: string;
  unfulfilled_by_slack: string;
  reason: string;
}

// Previous, undone fulfillment attempts for one order, oldest first. Reads as
// an empty list before migration 0245 is applied so the order page keeps
// rendering; the unfulfill action itself still requires the table.
export async function listOrderUnfulfillments(orderId: number): Promise<OrderUnfulfillmentRow[]> {
  try {
    const rows = await sql`
      select id, order_id, fulfillment_kind, fulfilled_at, fulfilled_by,
             fulfilled_by_slack, hcb_link, tracking, actual_cost_usd, pixels_paid,
             unfulfilled_at, unfulfilled_by, unfulfilled_by_slack, reason
        from shop_order_unfulfillments
       where order_id = ${orderId}
       order by unfulfilled_at asc, id asc`;
    return rows.map((r) => ({
      id: Number(r.id),
      order_id: Number(r.order_id),
      fulfillment_kind: r.fulfillment_kind === "grant" ? "grant" : "item",
      fulfilled_at: r.fulfilled_at ? new Date(r.fulfilled_at as string).toISOString() : null,
      fulfilled_by: String(r.fulfilled_by ?? ""),
      fulfilled_by_slack: String(r.fulfilled_by_slack ?? ""),
      hcb_link: String(r.hcb_link ?? ""),
      tracking: String(r.tracking ?? ""),
      actual_cost_usd: (r.actual_cost_usd as number | string | null) ?? null,
      pixels_paid: Number(r.pixels_paid) || 0,
      unfulfilled_at: new Date(r.unfulfilled_at as string).toISOString(),
      unfulfilled_by: String(r.unfulfilled_by ?? ""),
      unfulfilled_by_slack: String(r.unfulfilled_by_slack ?? ""),
      reason: String(r.reason ?? ""),
    }));
  } catch (e) {
    console.error("listOrderUnfulfillments", (e as Error).message);
    return [];
  }
}

// Every grant link already recorded on an order. The HCB grants import filters
// these out before matching, so a grant that was already marked sent (possibly
// on a different order) can never be recorded twice. Throws on a database
// failure: silently returning an empty list would make duplicates possible.
export async function listUsedHcbGrantLinks(): Promise<string[]> {
  // tracking is checked too: rows fulfilled before hcb_link existed stored the
  // grant URL there, and re-importing one of those would pay twice.
  const rows = await sql`
    select hcb_link as link from shop_orders where hcb_link like '%/grants/%'
    union
    select tracking as link from shop_orders where tracking like '%/grants/%'`;
  return rows.map((row) => String(row.link ?? "")).filter((link) => link !== "");
}

// A single order by id with the full fulfillment-list hydration (item
// category, image, beacon lock, source URL), for loading one order's detail
// pane without re-listing the queue.
export async function getHydratedShopOrder(id: number): Promise<ShopOrderRow | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const { data, error } = await db.from("shop_orders").select("*").eq("id", id).maybeSingle();
  if (error) {
    console.error("getHydratedShopOrder", error.message);
    return null;
  }
  if (!data) return null;
  const [row] = await hydrateShopOrderRows([data as ShopOrderRow]);
  return row ?? null;
}

// A single order by id, for the shipping-label print page - same row shape
// as listShopOrders (player_name/player_slack resolved the same way), just
// without the list/pagination machinery.
export async function getShopOrder(id: number): Promise<ShopOrderRow | null> {
  const { data, error } = await db.from("shop_orders").select("*").eq("id", id).maybeSingle();
  if (error) {
    console.error("getShopOrder", error.message);
    return null;
  }
  if (!data) return null;
  const row = data as ShopOrderRow;
  const { data: user } = await db
    .from("users")
    .select("display_name, real_name, slack_id")
    .eq("id", row.user_id)
    .maybeSingle();
  row.player_name = playerLabel(user as { display_name: string; real_name: string; slack_id: string | null } | null, row.user_id);
  row.player_display_name = String(user?.display_name ?? "").trim() || "Player";
  row.player_slack = user?.slack_id ?? null;
  row.item_source_url = null;
  return row;
}

export interface BuyerDetails {
  name: string;
  email: string;
  phone: string;
  /** Non-empty lines only, in mailing order (line1, line2, city/state/zip, country). */
  addressLines: string[];
}

// Shipping details for the fulfillment page's per-order "shipping info"
// disclosure - name, email, and decrypted mailing address, batched by user
// id so the fulfillment list doesn't do one query per card. Only fetched for
// orders actually shown there (see FulfillmentPage), never bundled into
// listShopOrders itself, so nothing else that reads shop_orders pulls PII it
// doesn't need.
export async function buyerDetailsByUserId(userIds: string[]): Promise<Map<string, BuyerDetails>> {
  const ids = [...new Set(userIds)];
  const out = new Map<string, BuyerDetails>();
  if (ids.length === 0) return out;
  const { data, error } = await db
    .from("users")
    .select(
      "id, first_name, last_name, real_name, email, phone, address_line1, address_line2, address_city, address_state, address_country, address_postal",
    )
    .in("id", ids);
  if (error) {
    console.error("buyerDetailsByUserId", error.message);
    return out;
  }
  for (const u of data ?? []) {
    const first = String(u.first_name ?? "").trim();
    const last = String(u.last_name ?? "").trim();
    const name = `${first} ${last}`.trim() || String(u.real_name ?? "").trim();
    const line1 = decryptPII(u.address_line1 as string | null);
    const line2 = decryptPII(u.address_line2 as string | null);
    const city = decryptPII(u.address_city as string | null);
    const state = decryptPII(u.address_state as string | null);
    const country = decryptPII(u.address_country as string | null);
    const postal = decryptPII(u.address_postal as string | null);
    const cityStateZip = [city, [state, postal].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    out.set(u.id as string, {
      name,
      email: String(u.email ?? "").trim(),
      phone: decryptPII(u.phone as string | null).trim(),
      addressLines: [line1, line2, cityStateZip, country].filter((l) => l.trim() !== ""),
    });
  }
  return out;
}

// Country only (decrypted), for orders whose full buyer details the viewer
// may not see (see canSeeBuyerDetails in lib/fulfillmentAccess.ts). Selects
// nothing but the id and country column, so no other PII is even read.
export async function buyerCountriesByUserId(userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)];
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const { data, error } = await db.from("users").select("id, address_country").in("id", ids);
  if (error) {
    console.error("buyerCountriesByUserId", error.message);
    return out;
  }
  for (const u of data ?? []) out.set(u.id as string, decryptPII(u.address_country as string | null).trim());
  return out;
}

// Orders a specific fulfiller has claimed (any stage), newest first , powers
// the order-history table on /fulfillers/[id].
export async function listOrdersForFulfiller(slackId: string, limit = 100): Promise<ShopOrderRow[]> {
  const { data, error } = await db
    .from("shop_orders")
    .select("*")
    .eq("claimed_by_slack", slackId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listOrdersForFulfiller", error.message);
    return [];
  }
  const rows = (data ?? []) as ShopOrderRow[];
  const ids = [...new Set(rows.map((r) => r.user_id))];
  const users = ids.length
    ? await db.from("users").select("id, display_name, real_name, slack_id").in("id", ids)
    : { data: [] };
  const names = new Map(
    (users.data ?? []).map((u) => [u.id as string, u as { display_name: string; real_name: string; slack_id: string | null }]),
  );
  for (const r of rows) {
    r.player_name = playerLabel(names.get(r.user_id), r.user_id);
    r.player_slack = names.get(r.user_id)?.slack_id ?? null;
    r.item_source_url = null;
  }
  return rows;
}

export async function countPendingOrders(): Promise<number> {
  const { count, error } = await db
    .from("shop_orders")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");
  if (error) {
    console.error("countPendingOrders", error.message);
    return 0;
  }
  return count ?? 0;
}

export async function shopOrderStatusCounts(): Promise<OrderCounts> {
  try {
    const rows = await sql`
      select status, count(*)::int as n, (count(*) filter (where flagged_at is not null))::int as flagged
      from shop_orders group by status`;
    return foldOrderCounts(rows as unknown as { status: string; n: number; flagged: number }[]);
  } catch (e) {
    console.error("shopOrderStatusCounts", (e as Error).message);
    return foldOrderCounts([]);
  }
}

export interface FeedItem {
  kind: "mod" | "team" | "review" | "pixels" | "payout";
  text: string;
  detail: string;
  href: string | null;
  when: string;
}

// One merged "what happened lately" stream, drawn from the sources the viewer
// is allowed to see. Feeds both the small overview widget and the full /audit
// page, which passes a much larger limit plus the filters below.
//
// `limit` bounds each source *before* the merge, so it doubles as the depth
// this can see back through. Filtering happens after, which means a narrow
// filter over a busy period can only match within the most recent `limit`
// rows of each source - /audit says so rather than implying it searched
// everything.
export async function listActivityFeed(opts: {
  mod: boolean;
  review: boolean;
  team: boolean;
  pixels: boolean;
  payouts?: boolean;
  limit?: number;
  /** Restrict to these kinds. Omit for all of them. */
  kinds?: FeedItem["kind"][];
  /** Case-insensitive substring match over the item's text and detail. */
  q?: string;
  /** ISO timestamp; drops anything older. */
  since?: string;
}): Promise<FeedItem[]> {
  const limit = opts.limit ?? 25;
  const staff = (label: string | null | undefined) => stripId(label ?? "");
  const [mods, team, audits, txs, payouts] = await Promise.all([
    opts.mod
      ? db.from("mod_actions").select("*").order("created_at", { ascending: false }).limit(limit)
      : Promise.resolve({ data: [] }),
    opts.team
      ? listTeamLog(limit).then((data) => ({ data }))
      : Promise.resolve({ data: [] }),
    // Only owners reach the activity feed (app/page.tsx, app/audit/page.tsx).
    opts.review ? listReviewAudits(limit, undefined, { realNames: true }) : Promise.resolve([]),
    opts.pixels
      ? db
          .from("pixel_transactions")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(limit)
      : Promise.resolve({ data: [] }),
    opts.payouts ? listReviewPayouts(undefined, limit) : Promise.resolve([]),
  ]);

  const modRows = (mods.data ?? []) as ModActionRow[];
  const txRows = ((txs as { data: unknown[] }).data ?? []) as PixelTxRow[];
  const userIds = [
    ...new Set([...modRows.map((m) => m.user_id), ...txRows.map((t) => t.user_id)]),
  ];
  const names = new Map<string, string>();
  if (userIds.length > 0) {
    const { data: users } = await db.from("users").select("id, display_name, real_name").in("id", userIds);
    for (const u of users ?? []) names.set(u.id as string, (u.real_name || u.display_name) as string);
  }
  const stripId = (s: string) => s.replace(/\s*\([^)]*\)\s*$/, "");

  const items: FeedItem[] = [];
  for (const m of modRows)
    items.push({
      kind: "mod",
      text: `${staff(m.actor)} · ${m.action.replaceAll("_", " ")} · ${names.get(m.user_id) ?? m.user_id}`,
      detail: m.detail,
      href: `/players/${m.user_id}`,
      when: m.created_at,
    });
  for (const t of (team.data ?? []) as TeamLogRow[])
    items.push({
      kind: "team",
      text: `${staff(t.actor)} · ${t.action} · ${t.name || t.slack_id}`,
      detail: t.reason || `${(t.before ?? []).join(", ") || "nothing"} → ${(t.after ?? []).join(", ") || "nothing"}`,
      href: "/reviewers",
      when: t.created_at,
    });
  for (const a of audits as ReviewAuditRow[])
    items.push({
      kind: "review",
      text: `${staff(a.reviewer)} · ${a.verdict.replaceAll("_", " ")} · ${a.project_name}`,
      detail: a.note,
      href: `/projects/${a.project_id}`,
      when: a.created_at,
    });
  for (const p of payouts as ReviewPayoutRow[]) {
    const slack = /\(([^)]+)\)\s*$/.exec(p.reviewer)?.[1] ?? p.reviewer_slack_id;
    items.push({
      kind: "payout",
      text:
        p.status === "pending"
          ? `${staff(p.reviewer)} · payout pending · ${p.project_name}`
          : `${staff(p.reviewer)} · paid ${p.paid_pixels}/${p.full_pixels} px · ${p.project_name}`,
      detail:
        p.status === "pending"
          ? "awaiting the final pass"
          : p.cut_pct > 0
            ? `cut ${p.cut_pct}% , ${p.cut_reason}`
            : p.credited
              ? "full payout"
              : "full payout , no game account linked",
      href: `/reviewers/${slack}`,
      when: p.settled_at ?? p.created_at,
    });
  }
  for (const t of txRows)
    items.push({
      kind: "pixels",
      text: `${names.get(t.user_id) ?? t.user_id} ${Number(t.amount) >= 0 ? "earned" : "lost"} ${Math.abs(Number(t.amount))} pixels`,
      detail: t.reason.replaceAll("_", " "),
      href: `/players/${t.user_id}`,
      when: t.created_at,
    });

  items.sort((a, b) => (a.when < b.when ? 1 : -1));
  return filterFeed(items, opts).slice(0, limit);
}

/**
 * Kind / text / age filter for a merged feed. Pure and exported so /audit's
 * filters have test coverage without standing up the database.
 */
export function filterFeed(
  items: FeedItem[],
  opts: { kinds?: FeedItem["kind"][]; q?: string; since?: string },
): FeedItem[] {
  const kinds = opts.kinds?.length ? new Set(opts.kinds) : null;
  const needle = opts.q?.trim().toLowerCase();
  // Parsed rather than string-compared: `when` is whatever each source's
  // timestamp column serialises to, and those aren't guaranteed to share a
  // format (a "+00:00" offset sorts differently against a "Z" string even
  // when the two instants are identical).
  const sinceMs = opts.since ? Date.parse(opts.since) : NaN;
  return items.filter((i) => {
    if (kinds && !kinds.has(i.kind)) return false;
    if (!Number.isNaN(sinceMs)) {
      const whenMs = Date.parse(i.when);
      if (Number.isNaN(whenMs) || whenMs < sinceMs) return false;
    }
    if (needle && !`${i.text} ${i.detail}`.toLowerCase().includes(needle)) return false;
    return true;
  });
}

export interface BanLogRow extends ModActionRow {
  player_name: string;
}

export async function listBanLog(limit = 100): Promise<BanLogRow[]> {
  const { data, error } = await db
    .from("mod_actions")
    .select("*")
    .in("action", ["ban", "unban"])
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listBanLog", error.message);
    return [];
  }
  const rows = (data ?? []) as BanLogRow[];
  await attachPlayerNames(rows);
  return rows;
}

// Referral system (see [[referral-system]] in project memory). 1px = $0.10
// (~40px/hr = $4.00/hr base, matching apps/server/src/xp.ts). Was 1px = $0.07
// until 2026-09-26, when pixelValueUsd was rescaled to make base/max payout
// land on whole px/hr (see the 018x_pixel_value_rescale migration) - the px
// amounts below were rescaled the same way (old px * 0.7, rounded), so the $
// intent behind each one is unchanged.
// Cut to roughly a third of the original rates on 2026-08-11 , referral
// payouts were too rich relative to actual submission volume this early;
// revisit once ships from referred players pick up.
// - Referred player: +4px/hr (~$0.40/hr) on top of their normal rate, for
//   their first newly-approved ship only.
// - Referrer: a one-time pixel reward once the referred player's first
//   qualifying ship clears an hour tier, then the contract closes.
// - Every 10th referral a referrer gets rewarded on also pays a milestone.
export const REFERRAL_BOOST_PX_PER_HOUR = 4; // $0.40
export const REFERRAL_BOOST_SHIP_CAP = 1;
export const REFERRAL_MILESTONE_EVERY = 10;
export const REFERRAL_MILESTONE_PX = 83; // $8.30
export const REFERRAL_TIERS: { minHours: number; key: string; px: number }[] = [
  { minHours: 100, key: "100h", px: 133 }, // $13.30
  { minHours: 50, key: "50h", px: 74 }, // $7.40
  { minHours: 25, key: "25h", px: 50 }, // $5.00
  { minHours: 10, key: "10h", px: 23 }, // $2.30
  { minHours: 5, key: "5h", px: 13 }, // $1.30
  { minHours: 2, key: "2h", px: 6 }, // $0.60
];

export function referralTierFor(hours: number): { key: string; px: number } | null {
  return REFERRAL_TIERS.find((t) => hours >= t.minHours) ?? null;
}

export interface ReferralRow {
  id: number;
  referrer_id: string;
  referred_id: string;
  created_at: string;
  rewarded_at: string | null;
  reward_tier: string | null;
  reward_pixels: number | null;
  boosted_ships: number;
  referrer_name: string;
  referred_name: string;
}

// Every referral, newest first, with both sides' names resolved , the
// "referrals" admin page's raw feed.
export async function listReferrals(limit = 500): Promise<ReferralRow[]> {
  const { data, error } = await db
    .from("referrals")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listReferrals", error.message);
    return [];
  }
  const rows = (data ?? []) as ReferralRow[];
  const ids = [...new Set(rows.flatMap((r) => [r.referrer_id, r.referred_id]))];
  const names = ids.length
    ? await db.from("users").select("id, display_name, real_name").in("id", ids)
    : { data: [] };
  const nameMap = new Map(
    (names.data ?? []).map((u) => [u.id as string, playerLabel(u as { display_name?: string; real_name?: string }, u.id as string)]),
  );
  for (const r of rows) {
    r.referrer_name = nameMap.get(r.referrer_id) ?? r.referrer_id;
    r.referred_name = nameMap.get(r.referred_id) ?? r.referred_id;
  }
  return rows;
}

export interface ReferrerLeaderboardRow {
  referrerId: string;
  name: string;
  total: number;
  rewarded: number;
  pixelsEarned: number;
  milestones: number;
}

// One row per referrer, ranked by pixels earned from referrals , for the
// top-of-page leaderboard on the referrals admin page.
export async function referrerLeaderboard(rows: ReferralRow[]): Promise<ReferrerLeaderboardRow[]> {
  const out = new Map<string, ReferrerLeaderboardRow>();
  for (const r of rows) {
    const row = out.get(r.referrer_id) ?? {
      referrerId: r.referrer_id,
      name: r.referrer_name,
      total: 0,
      rewarded: 0,
      pixelsEarned: 0,
      milestones: 0,
    };
    row.total++;
    if (r.rewarded_at) {
      row.rewarded++;
      row.pixelsEarned += Number(r.reward_pixels) || 0;
    }
    out.set(r.referrer_id, row);
  }
  for (const row of out.values()) {
    row.milestones = Math.floor(row.rewarded / REFERRAL_MILESTONE_EVERY);
    row.pixelsEarned += row.milestones * REFERRAL_MILESTONE_PX;
  }
  return [...out.values()].sort((a, b) => b.pixelsEarned - a.pixelsEarned);
}

export interface JournalRow {
  id: number;
  project_id: number;
  user_id: string;
  title: string;
  content: string;
  hours: number;
  // A reviewer's override for this one entry, set from the Journals tab -
  // null means "use the player's own claimed `hours` above, unchanged".
  approved_hours: number | null;
  // Why approved_hours is currently lower than hours - required whenever
  // approved_hours deflates, cleared back to null whenever it doesn't (see
  // 0178_journal_deflation_reason.sql).
  deflation_reason: string | null;
  created_at: string;
  edited_at: string | null;
}

export interface CollaboratorRow {
  id: number;
  project_id: number;
  user_id: string;
  invited_by: string;
  status: string;
  hackatime_projects: string[];
  hackatime_seconds: number | null;
  approved_hours: number | null;
  users?: Pick<UserRow, "id" | "display_name" | "real_name" | "slack_id"> | null;
}

// Accepted (and, for the reviewer's own visibility, pending) collaborators on
// one project, the owner in `projects.user_id` is never included here.
export async function listCollaboratorsForProject(projectId: number): Promise<CollaboratorRow[]> {
  const { data, error } = await db
    .from("project_collaborators")
    .select("*, users(id, display_name, real_name, slack_id)")
    .eq("project_id", projectId)
    .in("status", ["pending", "accepted"])
    .order("created_at", { ascending: true });
  if (error) {
    console.error("listCollaboratorsForProject", error.message);
    return [];
  }
  return (data ?? []) as CollaboratorRow[];
}

// Bulk lookup for list views, only accepted collaborators (what's actually
// worth showing next to the owner in a table row).
export async function collaboratorsByProject(
  projectIds: number[],
): Promise<Map<number, CollaboratorRow[]>> {
  const map = new Map<number, CollaboratorRow[]>();
  if (projectIds.length === 0) return map;
  const { data, error } = await db
    .from("project_collaborators")
    // No real_name: list views only show a count / handle (see QUEUE_SELECT).
    .select("*, users(id, display_name, slack_id)")
    .in("project_id", projectIds)
    .eq("status", "accepted");
  if (error) {
    console.error("collaboratorsByProject", error.message);
    return map;
  }
  for (const row of (data ?? []) as CollaboratorRow[]) {
    const list = map.get(row.project_id) ?? [];
    list.push(row);
    map.set(row.project_id, list);
  }
  return map;
}

export async function getProject(id: number) {
  const { data, error } = await db
    .from("projects")
    .select(
      "*, users(id, display_name, real_name, first_name, last_name, email, slack_id, birthday, address_line1, address_line2, address_city, address_state, address_country, address_postal), sidequests(id, name, region, reward, min_hours, description, brief)",
    )
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  const project = data as ProjectWithUser;
  const [journals, actions, reviewAudits] = await Promise.all([
    db
      .from("project_journals")
      .select("*")
      .eq("project_id", id)
      .order("created_at", { ascending: false }),
    db
      .from("mod_actions")
      .select("*")
      .eq("user_id", project.user_id)
      .in("action", [
        "project_approved",
        "project_first_pass",
        "project_needs_changes",
        "review_reverted",
        "project_hours_deflated",
      ])
      .order("created_at", { ascending: false }),
    listReviewAuditsForProject(id),
  ]);
  const verdicts = ((actions.data ?? []) as ModActionRow[]).filter((a) =>
    detailMatchesProject(a.detail, project.name),
  );
  return {
    project,
    journals: (journals.data ?? []) as JournalRow[],
    verdicts,
    reviewAudits,
  };
}

// Only the columns the projects table renders. select("*") here shipped every
// project's full description/AI/funding fields for up to 500 rows.
const PROJECT_LIST_COLUMNS = [
  "id",
  "user_id",
  "name",
  "description",
  "status",
  "is_peak",
  "archived_at",
  "repo_url",
  "demo_url",
  "hackatime_projects",
  "created_at",
].join(", ");

export async function listProjects(
  query?: string,
  opts: { archived?: boolean; includeArchived?: boolean } = {},
): Promise<ProjectWithUser[]> {
  const base = () => {
    let q = db
      .from("projects")
      .select(`${PROJECT_LIST_COLUMNS}, users(id, display_name, real_name, slack_id)`)
      .order("created_at", { ascending: false })
      .limit(500);
    // archived: only archived. includeArchived: both. default: only active.
    if (opts.archived) q = q.not("archived_at", "is", null);
    else if (!opts.includeArchived) q = q.is("archived_at", null);
    return q;
  };
  let byName = base();
  if (query) byName = byName.ilike("name", `%${query}%`);
  // A bare number ("747" or "#747") also finds the project with that id.
  const number = projectNumber(query);
  const [named, byId] = await Promise.all([
    byName,
    number !== null ? base().eq("id", number) : Promise.resolve({ data: [], error: null }),
  ]);
  if (named.error) {
    console.error("listProjects", named.error.message);
    return [];
  }
  if (byId.error) console.error("listProjects by id", byId.error.message);
  const exact = (byId.data ?? []) as ProjectWithUser[];
  const seen = new Set(exact.map((p) => Number(p.id)));
  return [...exact, ...((named.data ?? []) as ProjectWithUser[]).filter((p) => !seen.has(Number(p.id)))];
}

// Approved projects with no Airtable record yet. A count, not a list: the
// projects page only needs the number to label its "send missing" button.
export async function countMissingAirtableProjects(): Promise<number> {
  try {
    const rows = await sql`
      select count(*)::int as n
      from projects
      where status = 'approved' and airtable_record_id is null
        and banned_at is null and rejected_at is null
    `;
    return Number(rows[0]?.n) || 0;
  } catch (e) {
    console.error("countMissingAirtableProjects", (e as Error).message);
    return 0;
  }
}

export async function listIdeas(query?: string): Promise<IdeaWithUser[]> {
  let q = db
    .from("ideas")
    .select("*, users(id, display_name, real_name)")
    .order("created_at", { ascending: false })
    .limit(500);
  if (query) q = q.ilike("title", `%${query}%`);
  const { data, error } = await q;
  if (error) {
    console.error("listIdeas", error.message);
    return [];
  }
  return (data ?? []) as IdeaWithUser[];
}

export async function listBans(): Promise<BanRow[]> {
  const { data, error } = await db
    .from("bans")
    .select("*, users(id, display_name, real_name)")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) {
    console.error("listBans", error.message);
    return [];
  }
  return (data ?? []) as BanRow[];
}

// Ban proposals: the moderator role that created these was removed in the
// hardened relaunch (0215_owner_only_admins.sql). Existing pending rows are
// still listed so an owner can confirm (creating the real `bans` row) or reject.
export interface BanProposalRow {
  id: number;
  user_id: string;
  reason: string;
  hours: number;
  proposed_by: string;
  status: "pending" | "confirmed" | "rejected";
  decided_by: string | null;
  decided_at: string | null;
  ban_id: number | null;
  created_at: string;
  users?: Pick<UserRow, "id" | "display_name" | "real_name"> | null;
}

export async function listBanProposals(status?: string): Promise<BanProposalRow[]> {
  let q = db
    .from("ban_proposals")
    .select("*, users(id, display_name, real_name)")
    .order("created_at", { ascending: false })
    .limit(200);
  if (status) q = q.eq("status", status);
  const { data, error } = await q;
  if (error) {
    console.error("listBanProposals", error.message);
    return [];
  }
  return (data ?? []) as BanProposalRow[];
}

export async function getBanProposal(id: number): Promise<BanProposalRow | null> {
  const { data, error } = await db
    .from("ban_proposals")
    .select("*, users(id, display_name, real_name)")
    .eq("id", id)
    .single();
  if (error || !data) return null;
  return data as BanProposalRow;
}

export async function decideBanProposal(
  id: number,
  status: "confirmed" | "rejected",
  by: string,
  banId?: number,
): Promise<void> {
  const { error } = await db
    .from("ban_proposals")
    .update({ status, decided_by: by, decided_at: new Date().toISOString(), ban_id: banId ?? null })
    .eq("id", id);
  if (error) console.error("decideBanProposal", error.message);
}

export async function listViolations(limit = 100): Promise<ViolationRow[]> {
  const { data, error } = await db
    .from("violations")
    .select("*, users(id, display_name, real_name, slack_id)")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("listViolations", error.message);
    return [];
  }
  return (data ?? []) as ViolationRow[];
}

export type PlayerListRow = Pick<
  UserRow,
  "id" | "display_name" | "real_name" | "slack_id" | "oauth_provider" | "created_at"
> & { projectCount: number; violationCount: number; activeBan: BanRow | null };

// Player list with per-player counts. This used to pull every project,
// violation and ban row and join them in JS; the correlated subqueries below
// only touch the rows for the 500 players actually being shown (and use the
// user_id indexes on those tables). Only the columns the table renders are
// selected, not the encrypted PII columns select("*") used to pull.
export async function listPlayers(query?: string): Promise<PlayerListRow[]> {
  try {
    const like = query ? query.replace(/[,()%*\\]/g, " ").trim() : "";
    const rows = (like
      ? await sql`
          select u.id, u.display_name, u.real_name, u.slack_id, u.oauth_provider, u.created_at,
            (select count(*) from projects p where p.user_id = u.id)::int as project_count,
            (select count(*) from violations v where v.user_id = u.id)::int as violation_count,
            (select to_jsonb(b) from bans b
              where b.user_id = u.id and b.lifted_at is null
                and (b.expires_at is null or b.expires_at > now())
              order by b.created_at desc limit 1) as active_ban
          from users u
          where u.display_name ilike ${`%${like}%`} or u.real_name ilike ${`%${like}%`}
          order by u.created_at desc
          limit 500
        `
      : await sql`
          select u.id, u.display_name, u.real_name, u.slack_id, u.oauth_provider, u.created_at,
            (select count(*) from projects p where p.user_id = u.id)::int as project_count,
            (select count(*) from violations v where v.user_id = u.id)::int as violation_count,
            (select to_jsonb(b) from bans b
              where b.user_id = u.id and b.lifted_at is null
                and (b.expires_at is null or b.expires_at > now())
              order by b.created_at desc limit 1) as active_ban
          from users u
          order by u.created_at desc
          limit 500
        `) as unknown as (PlayerListRow & {
          project_count: number;
          violation_count: number;
          active_ban: BanRow | null;
        })[];
    return rows.map(({ project_count, violation_count, active_ban, ...user }) => ({
      ...user,
      projectCount: Number(project_count) || 0,
      violationCount: Number(violation_count) || 0,
      activeBan: active_ban ?? null,
    }));
  } catch (e) {
    console.error("listPlayers", (e as Error).message);
    return [];
  }
}

export async function getPlayer(id: string) {
  const [user, states, projects, violations, bans, actions] = await Promise.all([
    db.from("users").select("*").eq("id", id).single(),
    db.from("player_state").select("*").eq("user_id", id).order("updated_at", { ascending: false }),
    db.from("projects").select("*").eq("user_id", id).order("created_at", { ascending: false }),
    db.from("violations").select("*").eq("user_id", id).order("created_at", { ascending: false }),
    db.from("bans").select("*").eq("user_id", id).order("created_at", { ascending: false }),
    db.from("mod_actions").select("*").eq("user_id", id).order("created_at", { ascending: false }).limit(50),
  ]);
  if (user.error || !user.data) return null;
  return {
    user: user.data as UserRow,
    states: (states.data ?? []) as PlayerStateRow[],
    projects: (projects.data ?? []) as ProjectRow[],
    violations: (violations.data ?? []) as ViolationRow[],
    bans: (bans.data ?? []) as BanRow[],
    actions: (actions.data ?? []) as ModActionRow[],
  };
}

export async function logModAction(
  userId: string,
  action: string,
  detail: string,
  actor: string,
): Promise<void> {
  const { error } = await db
    .from("mod_actions")
    .insert({ user_id: userId, action, detail, actor });
  if (error) console.error("logModAction", error.message);
}

export interface SearchResults {
  players: { id: string; display_name: string; real_name: string; slack_id: string | null }[];
  projects: { id: number; name: string; status: string; kind: string | null; user_id: string; users: { display_name: string | null } | null }[];
}

export async function globalSearch(
  query: string,
  opts: { players: boolean; projects: boolean },
): Promise<SearchResults> {
  const clean = query.replace(/[,()%*\\]/g, " ").trim();
  const number = projectNumber(query);
  // A single digit is too short to search names with, but is still a project number.
  if (clean.length < 2 && number === null) return { players: [], projects: [] };
  const like = `%${clean}%`;
  const nameSearch = clean.length >= 2;

  const [playersRes, projectsRes, projectById] = await Promise.all([
    opts.players && nameSearch
      ? db
          .from("users")
          .select("id, display_name, real_name, slack_id")
          .or(`display_name.ilike.${like},real_name.ilike.${like},slack_id.ilike.${like}`)
          .order("created_at", { ascending: false })
          .limit(6)
      : Promise.resolve({ data: [], error: null }),
    opts.projects && nameSearch
      ? db
          .from("projects")
          .select("id, name, status, kind, user_id, users(display_name)")
          .is("archived_at", null)
          .ilike("name", like)
          .order("created_at", { ascending: false })
          .limit(6)
      : Promise.resolve({ data: [], error: null }),
    opts.projects && number !== null
      ? db
          .from("projects")
          .select("id, name, status, kind, user_id, users(display_name)")
          .is("archived_at", null)
          .eq("id", number)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (playersRes.error) console.error("globalSearch players", playersRes.error.message);
  if (projectsRes.error) console.error("globalSearch projects", projectsRes.error.message);
  if (projectById.error) console.error("globalSearch project by id", projectById.error.message);

  // The project with that number first, then the name matches.
  const exact = (projectById.data ?? []) as unknown as SearchResults["projects"];
  const seen = new Set(exact.map((p) => Number(p.id)));
  const named = ((projectsRes.data ?? []) as unknown as SearchResults["projects"]).filter((p) => !seen.has(Number(p.id)));
  return {
    players: (playersRes.data ?? []) as SearchResults["players"],
    projects: [...exact, ...named],
  };
}

export interface VaultReward {
  icon?: string;
  label?: string;
}

export interface VaultLevelRow {
  id: number;
  level: number;
  energy_required: number;
  title: string;
  blurb: string;
  rewards: VaultReward[];
  position: number;
  active: boolean;
  unlocked_at: string | null;
  top1_re: number;
  top2_re: number;
  top3_re: number;
}

export async function listVaultLevels(): Promise<VaultLevelRow[]> {
  const { data, error } = await db
    .from("vault_levels")
    .select("*")
    .order("position", { ascending: true })
    .order("level", { ascending: true });
  if (error) {
    console.error("listVaultLevels", error.message);
    return [];
  }
  return (data ?? []).map((r) => ({
    ...(r as VaultLevelRow),
    rewards: Array.isArray((r as { rewards?: unknown }).rewards)
      ? ((r as { rewards: VaultReward[] }).rewards)
      : [],
  })) as VaultLevelRow[];
}

export interface StoryNodeRow {
  id: number;
  kind: string;
  seal: string;
  tag: string;
  duration: string;
  title: string;
  body: string;
  quote: string;
  outcome: string;
  position: number;
  active: boolean;
}

export async function listStoryNodes(): Promise<StoryNodeRow[]> {
  const { data, error } = await db
    .from("story_nodes")
    .select("*")
    .order("position", { ascending: true })
    .order("id", { ascending: true });
  if (error) {
    console.error("listStoryNodes", error.message);
    return [];
  }
  return (data ?? []) as StoryNodeRow[];
}

export interface PixelFlowPoint {
  date: string;
  given: number;
  deducted: number;
}

// Daily pixel flow for the overview chart: positive amounts are pixels given
// out, negative are spent/deducted (charted as a positive magnitude). Summed
// per UTC day in Postgres so the page doesn't pull every transaction row.
export async function getPixelFlowSeries(days = 30): Promise<PixelFlowPoint[]> {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const startMs = today.getTime() - (days - 1) * 86400_000;
  const empty = (): PixelFlowPoint[] =>
    Array.from({ length: days }, (_, i) => ({
      date: new Date(startMs + i * 86400_000).toISOString().slice(0, 10),
      given: 0,
      deducted: 0,
    }));
  try {
    const rows = (await sql`
      with days as (
        select generate_series(
          ${new Date(startMs).toISOString()}::timestamptz,
          ${new Date(startMs + (days - 1) * 86400_000).toISOString()}::timestamptz,
          interval '1 day'
        ) as day
      )
      select to_char(d.day at time zone 'utc', 'YYYY-MM-DD') as date,
             coalesce(sum(case when t.amount >= 0 then t.amount else 0 end), 0)::float8 as given,
             coalesce(sum(case when t.amount < 0 then -t.amount else 0 end), 0)::float8 as deducted
      from days d
      left join pixel_transactions t
        on t.created_at >= d.day and t.created_at < d.day + interval '1 day'
      group by d.day
      order by d.day
    `) as unknown as { date: string; given: number; deducted: number }[];
    return rows.map((r) => ({
      date: r.date,
      given: Number(r.given) || 0,
      deducted: Number(r.deducted) || 0,
    }));
  } catch (e) {
    console.error("getPixelFlowSeries", (e as Error).message);
    return empty();
  }
}

export interface ShopSalesPoint {
  date: string;
  count: number;
}

// Shop activity per day for the shop chart. Purchases aren't enabled yet, so
// this counts trophy claims (shop_claims); it becomes real sales once buying
// goes live and starts writing here.
export async function getShopSalesSeries(days = 30): Promise<ShopSalesPoint[]> {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const startMs = today.getTime() - (days - 1) * 86400_000;
  const { data, error } = await db
    .from("shop_claims")
    .select("claimed_at")
    .gte("claimed_at", new Date(startMs).toISOString())
    .limit(50000);
  if (error) {
    console.error("getShopSalesSeries", error.message);
    return Array.from({ length: days }, (_, i) => ({
      date: new Date(startMs + i * 86400_000).toISOString().slice(0, 10),
      count: 0,
    }));
  }
  const counts = new Map<string, number>();
  for (const r of data ?? []) {
    const key = new Date((r as { claimed_at: string }).claimed_at).toISOString().slice(0, 10);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from({ length: days }, (_, i) => {
    const key = new Date(startMs + i * 86400_000).toISOString().slice(0, 10);
    return { date: key, count: counts.get(key) ?? 0 };
  });
}

/**
 * A player's lifetime Restoration Energy: every approved project's hours
 * weighted by the tier it was shipped at. This is what sets their payout rate
 * and their level, so both the review UI and the payout path read it from here
 * rather than keeping their own copies - a duplicated rate table drifted once
 * already (40/60 vs the real 50/79, fixed 2026-08-01).
 *
 * The DB column is `projects.level` but holds the tier (1-4); it predates the
 * player-facing 1-100 level and isn't worth a rename migration.
 */

/** Mirrors the server's approved collaborator RE calculation. Project owner
 * hours are separate; banked collaborators must still count after removal.
 * Fetch parent projects separately (pgCompat doesn't support nested joins).
 */
async function dashboardBankedCollaborations(
  userId: string,
  excludeProjectId?: number,
): Promise<Array<{ hours: number; tier: number }>> {
  const { data: collaborations, error: collabError } = await db
    .from("project_collaborators")
    .select("project_id, user_id, approved_hours, prior_approved_hours")
    .eq("user_id", userId)
    .in("status", ["accepted", "removed"]);
  if (collabError) throw new Error(`Failed reading approved collaborations: ${collabError.message}`);
  const rows = (collaborations ?? []).filter((c) =>
    !excludeProjectId || Number(c.project_id) !== excludeProjectId
  );
  if (rows.length === 0) return [];

  const { data: projects, error: projectError } = await db
    .from("projects")
    .select("id, user_id, status, is_update, level")
    .in("id", [...new Set(rows.map((c) => Number(c.project_id)))])
    .in("status", EARNED_PROJECT_STATUSES)
    .is("banned_at", null);
  if (projectError) throw new Error(`Failed reading collaborator projects: ${projectError.message}`);
  const byId = new Map((projects ?? []).map((p) => [Number(p.id), p]));
  const banked: Array<{ hours: number; tier: number }> = [];
  for (const c of rows) {
    const p = byId.get(Number(c.project_id));
    if (!p || p.user_id === c.user_id) continue;
    const hours = earnedCollaboratorHours(
      { status: String(p.status), is_update: p.is_update === true },
      {
        approved_hours: c.approved_hours == null ? null : Number(c.approved_hours),
        prior_approved_hours: c.prior_approved_hours == null ? null : Number(c.prior_approved_hours),
      },
    );
    if (hours !== null && hours > 0) banked.push({ hours, tier: Number(p.level) || 1 });
  }
  return banked;
}

/** Reviewer-side lifetime RE must include flat Vault awards just like the
 * game wallet; otherwise the approval payout can use a lower hourly rate.
 */
async function dashboardBonusReFor(userId: string): Promise<number> {
  const { data, error } = await db
    .from("vault_chapter_awards")
    .select("re_awarded")
    .eq("user_id", userId);
  if (error) throw new Error(`Failed reading Vault RE: ${error.message}`);
  return (data ?? []).reduce((sum, award) => sum + (Number(award.re_awarded) || 0), 0);
}

export async function lifetimeRe(userId: string, excludeProjectId?: number): Promise<number> {
  let q = db
    .from("projects")
    .select("id, approved_hours, hackatime_seconds, level, sidequest_id, status, is_update, prior_approved_hours")
    .eq("user_id", userId)
    .in("status", EARNED_PROJECT_STATUSES)
    .is("banned_at", null);
  if (excludeProjectId) q = q.neq("id", excludeProjectId);
  const [{ data, error }, collaborations, vaultBonusRe] = await Promise.all([
    q,
    dashboardBankedCollaborations(userId, excludeProjectId),
    dashboardBonusReFor(userId),
  ]);
  if (error) throw new Error(`Failed reading owned approved projects: ${error.message}`);
  const ownedRe = (data ?? []).reduce((s, p) => {
    const h = earnedProjectHours(p);
    return s + (h === null ? 0 : reForProject(h, Number(p.level) || 1, p.sidequest_id != null));
  }, 0);
  const collaboratorRe = collaborations.reduce((s, c) => s + reForHours(c.hours, c.tier), 0);
  return Math.round((ownedRe + collaboratorRe + vaultBonusRe) * 10) / 10;
}

export interface ShowNTellRound {
  id: number;
  title: string;
  is_open: boolean;
  opened_at: string | null;
  closed_at: string | null;
  created_by: string;
  created_at: string;
}

export interface ShowNTellEntry {
  id: number;
  round_id: number;
  // null for a freeform custom entry (see custom_name) - not backed by a real
  // projects row.
  project_id: number | null;
  added_by: string;
  project_name: string;
  project_owner: string;
  vote_count: number;
  voters: { id: string; name: string; voted_at: string }[];
}

export async function listShowNTellRounds(): Promise<ShowNTellRound[]> {
  const { data, error } = await db
    .from("show_n_tell_rounds")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) {
    console.error("listShowNTellRounds", error.message);
    return [];
  }
  return (data ?? []) as ShowNTellRound[];
}

export async function listShowNTellEntries(roundId: number): Promise<ShowNTellEntry[]> {
  // pgCompat only supports one level of embedded relation select - see its
  // own header comment - so projects(...users(...)) (two levels deep) isn't
  // valid here; the owner name is fetched separately below instead.
  const { data, error } = await db
    .from("show_n_tell_entries")
    .select("id, round_id, project_id, added_by, custom_name, projects(name, user_id)")
    .eq("round_id", roundId);
  if (error) {
    console.error("listShowNTellEntries", error.message);
    return [];
  }
  const entries = (data ?? []) as unknown as {
    id: number;
    round_id: number;
    project_id: number | null;
    added_by: string;
    custom_name: string | null;
    projects: { name?: string; user_id?: string } | null;
  }[];
  const entryIds = entries.map((e) => e.id);
  const votesByEntry = new Map<number, { user_id: string; created_at: string }[]>();
  if (entryIds.length > 0) {
    const { data: votes } = await db
      .from("show_n_tell_votes")
      .select("entry_id, user_id, created_at")
      .in("entry_id", entryIds);
    for (const v of votes ?? []) {
      const eid = v.entry_id as number;
      if (!votesByEntry.has(eid)) votesByEntry.set(eid, []);
      votesByEntry.get(eid)!.push({
        user_id: v.user_id as string,
        created_at: v.created_at as string,
      });
    }
  }
  const allVoterIds = [
    ...new Set(
      [...votesByEntry.values()]
        .flat()
        .map((v) => v.user_id),
    ),
  ];
  const ownerIds = [
    ...new Set(entries.map((e) => e.projects?.user_id).filter((id): id is string => !!id)),
  ];
  const allUserIds = [...new Set([...ownerIds, ...allVoterIds])];
  const userName = new Map<string, string>();
  if (allUserIds.length > 0) {
    const { data: users } = await db.from("users").select("id, display_name").in("id", allUserIds);
    for (const u of users ?? []) userName.set(u.id as string, (u.display_name as string) ?? "");
  }
  return entries.map((e) => ({
    id: e.id,
    round_id: e.round_id,
    project_id: e.project_id,
    added_by: e.added_by,
    project_name: e.projects?.name || e.custom_name || "",
    project_owner: (e.projects?.user_id && userName.get(e.projects.user_id)) || "",
    vote_count: (votesByEntry.get(e.id) ?? []).length,
    voters: (votesByEntry.get(e.id) ?? [])
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
      .map((v) => ({
        id: v.user_id,
        name: userName.get(v.user_id) ?? "",
        voted_at: v.created_at,
      })),
  }));
}

// A CT member can add any non-banned project, shipped or still in draft -
// a live Show & Tell often features work in progress, not just approved
// ships. Used by the dashboard's "add entry" search, name match is enough
// for picking from a handful of results.
export async function searchShippableProjects(
  query: string,
): Promise<{ id: number; name: string; owner: string }[]> {
  const q = query.trim();
  if (!q) return [];
  const { data, error } = await db
    .from("projects")
    .select("id, name, users(display_name)")
    .ilike("name", `%${q}%`)
    .in("status", ["draft", "needs_changes", "shipped", "second_review", "fraud_review", "approved"])
    .is("banned_at", null)
    .limit(15);
  if (error) {
    console.error("searchShippableProjects", error.message);
    return [];
  }
  return ((data ?? []) as unknown as { id: number; name: string; users?: { display_name?: string } | null }[]).map(
    (p) => ({ id: p.id, name: p.name, owner: p.users?.display_name ?? "" }),
  );
}

// Submissions from the public, no-account forms at pixl.hackclub.com/form/*
// (see apps/server/src/routes/forms.ts) - form_key keeps this generic for
// future forms beyond the reviewer-recruitment one it started as.
export interface FormSubmissionRow {
  id: number;
  form_key: string;
  slack_id: string;
  name: string;
  answers: Record<string, string>;
  status: "pending" | "accepted" | "rejected";
  decided_by: string;
  decided_at: string | null;
  decision_note: string;
  created_at: string;
  // "Kept for later" - see markFormSubmissionInteresting in app/actions.ts.
  // Doesn't touch status (still 'pending' until a real accept/reject), just
  // moves the submission into its own section on the Forms tab and DMs the
  // applicant that they cleared a first pass.
  interesting_at: string | null;
  interesting_by: string;
}

export async function listFormSubmissions(formKey?: string): Promise<FormSubmissionRow[]> {
  let query = db.from("form_submissions").select("*");
  if (formKey) query = query.eq("form_key", formKey);
  const { data, error } = await query.order("created_at", { ascending: false });
  if (error) {
    console.error("listFormSubmissions", error.message);
    return [];
  }
  return (data ?? []) as FormSubmissionRow[];
}

export async function countPendingFormSubmissions(): Promise<number> {
  const { count, error } = await db
    .from("form_submissions")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");
  if (error) return 0;
  return count ?? 0;
}

// Per-form settings (title/description/questions/close date) - see
// apps/server/drizzle/0170_form_configs.sql and the public
// GET /api/forms/:formKey/config endpoint apps/web-shell's form page reads.
export interface FormQuestion {
  key: string;
  label: string;
}

export interface FormConfigRow {
  form_key: string;
  title: string;
  description: string;
  questions: FormQuestion[];
  close_at: string | null;
  updated_by: string;
  updated_at: string;
}

export async function listFormConfigs(): Promise<FormConfigRow[]> {
  const { data, error } = await db.from("form_configs").select("*").order("form_key");
  if (error) {
    console.error("listFormConfigs", error.message);
    return [];
  }
  return (data ?? []) as FormConfigRow[];
}
