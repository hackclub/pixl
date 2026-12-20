import { hackatimeCutoffUnix } from "../config.generated.js";

// Thin client for the HackTime API. We only need the authenticated project
// list (used to show "connected" + per-project time and to offer projects to
// link). Base URL is overridable via env for staging.
const BASE = (process.env.HACKATIME_BASE ?? "https://hackatime.hackclub.com").replace(/\/$/, "");
const PROJECTS_PATH = "/api/v1/authenticated/projects";

export interface HackatimeProject {
  name: string;
  seconds: number;
  // Set by /api/hackatime/stats (not fetchHackatimeStats itself) once it's
  // checked the project's activity against HACKATIME_CUTOFF.
  beforeCutoff?: boolean;
  secondsSinceCutoff?: number;
}

export interface HackatimeStats {
  connected: boolean;
  projects: HackatimeProject[];
  totalSeconds: number;
  error?: string;
}

const DISCONNECTED: HackatimeStats = { connected: false, projects: [], totalSeconds: 0 };

// Hours logged before this date predate the challenge and don't count toward
// ship eligibility, even for Hackatime projects/accounts that existed long
// before someone joined Pixl. Until this date passes, *everyone* reads as 0h
// countable and nothing can be shipped, that's intended, but it means the
// client copy has to explain it (see htBlockerText in web/projects/index.html,
// which mirrors this date; change both together).
export const HACKATIME_CUTOFF = hackatimeCutoffUnix;

// Hackatime's own fraud signal for a user. The public endpoint masks the
// internal "yellow"/suspected level to blue and only ever returns blue, red
// (convicted) or green (trusted). Never throws: null means Hackatime was
// unreachable or didn't recognize the user, which callers must treat as
// "couldn't check", never as red.
export interface HackatimeTrust {
  level: string;
  value: number;
}

export function isRedHackatimeTrustLevel(level: string | null | undefined): boolean {
  const normalized = (level ?? "").trim().toLowerCase();
  // "convicted" is the pre-2026 spelling kept by older data/records.
  return normalized === "red" || normalized === "convicted";
}

export async function fetchHackatimeTrust(
  slackId: string | null | undefined,
): Promise<HackatimeTrust | null> {
  const id = (slackId ?? "").trim();
  if (!id) return null;
  try {
    const res = await fetch(
      `${BASE}/api/v1/users/${encodeURIComponent(id)}/trust_factor`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { trust_level?: unknown; trust_value?: unknown };
    if (typeof json.trust_level !== "string" || !json.trust_level) return null;
    return { level: json.trust_level, value: Number(json.trust_value) || 0 };
  } catch (e) {
    console.error("[hackatime] trust fetch failed:", (e as Error)?.message ?? e);
    return null;
  }
}

export interface HackatimeSpan {
  start: number;
  end: number;
}

export async function fetchProjectSpansChecked(
  slackId: string,
  token: string | null,
  projectName: string,
): Promise<{ ok: boolean; spans: HackatimeSpan[] }> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const url =
    `${BASE}/api/v1/users/${encodeURIComponent(slackId)}/heartbeats/spans` +
    `?filter_by_project=${encodeURIComponent(projectName)}`;
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return { ok: false, spans: [] };
    const json = (await res.json()) as {
      spans?: { start_time?: number; end_time?: number }[];
    };
    return {
      ok: true,
      spans: (json.spans ?? [])
        .map((s) => ({ start: Number(s.start_time) || 0, end: Number(s.end_time) || 0 }))
        .filter((s) => s.end > s.start),
    };
  } catch (e) {
    console.error("[hackatime] spans fetch failed:", (e as Error)?.message ?? e);
    return { ok: false, spans: [] };
  }
}

async function fetchProjectSpans(
  slackId: string,
  token: string | null,
  projectName: string,
): Promise<HackatimeSpan[]> {
  return (await fetchProjectSpansChecked(slackId, token, projectName)).spans;
}

/** Seconds of `spans` that fall inside [startUnix, endUnix], clipped on both ends. */
export function secondsBetween(
  spans: HackatimeSpan[],
  startUnix: number,
  endUnix: number = Number.POSITIVE_INFINITY,
): number {
  let sum = 0;
  for (const s of spans) {
    const lo = Math.max(s.start, startUnix);
    const hi = Math.min(s.end, endUnix);
    if (hi > lo) sum += hi - lo;
  }
  return Math.max(0, Math.round(sum));
}

function secondsSince(spans: HackatimeSpan[], sinceUnix: number): number {
  return secondsBetween(spans, sinceUnix);
}

export function uniqueProjectNames(names: string[]): string[] {
  return [...new Set(names)];
}

const MAX_LINKED_PROJECTS = 50;

export function normalizeHackatimeProjects(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return uniqueProjectNames(raw.map((p: unknown) => String(p))).slice(0, MAX_LINKED_PROJECTS);
}

export async function fetchTrackedSecondsBetween(
  slackId: string | null,
  token: string | null,
  projectNames: string[],
  windows: { startUnix: number; endUnix: number }[],
): Promise<{ ok: boolean; seconds: number[] }> {
  const zeros = windows.map(() => 0);
  if (!slackId || projectNames.length === 0) return { ok: true, seconds: zeros };
  const fetched = await Promise.all(
    uniqueProjectNames(projectNames).map((name) => fetchProjectSpansChecked(slackId, token, name)),
  );
  return {
    ok: fetched.every((f) => f.ok),
    seconds: windows.map((w) =>
      fetched.reduce((sum, f) => sum + secondsBetween(f.spans, w.startUnix, w.endUnix), 0),
    ),
  };
}

// Sum of tracked seconds across the given project names, clipped to only the
// portion after `sinceUnix` (defaults to the event cutoff). Requires the
// player's Hackatime-linked Slack id since heartbeat spans aren't exposed on
// the token-only "authenticated" alias used by fetchHackatimeStats.
export async function fetchTrackedSecondsSince(
  slackId: string | null,
  token: string | null,
  projectNames: string[],
  sinceUnix: number = HACKATIME_CUTOFF,
): Promise<number> {
  if (!slackId || projectNames.length === 0) return 0;
  const totals = await Promise.all(
    uniqueProjectNames(projectNames).map(async (name) =>
      secondsSince(await fetchProjectSpans(slackId, token, name), sinceUnix),
    ),
  );
  return totals.reduce((sum, s) => sum + s, 0);
}

export interface HackatimeActivitySummary {
  firstActivity: number | null;
  secondsSinceCutoff: number;
}

// One spans fetch, two answers: whether a project has activity from before
// the event cutoff (so the picker can warn about it) and how many seconds
// would actually count if linked (so the ship-readiness checklist doesn't
// promise more than the server will credit).
export async function fetchProjectActivitySummary(
  slackId: string | null,
  token: string | null,
  projectName: string,
  sinceUnix: number = HACKATIME_CUTOFF,
): Promise<HackatimeActivitySummary> {
  if (!slackId) return { firstActivity: null, secondsSinceCutoff: 0 };
  const spans = await fetchProjectSpans(slackId, token, projectName);
  if (spans.length === 0) return { firstActivity: null, secondsSinceCutoff: 0 };
  return {
    firstActivity: Math.min(...spans.map((s) => s.start)),
    secondsSinceCutoff: secondsSince(spans, sinceUnix),
  };
}

export async function fetchHackatimeStats(token: string | null): Promise<HackatimeStats> {
  if (!token) return DISCONNECTED;
  try {
    const res = await fetch(BASE + PROJECTS_PATH, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 401) return { ...DISCONNECTED, error: "invalid_key" };
    if (!res.ok) return { ...DISCONNECTED, error: `http_${res.status}` };

    const body = (await res.json()) as {
      projects?: unknown[];
      data?: { projects?: unknown[] };
    };
    const raw = body.projects ?? body.data?.projects ?? [];
    const projects: HackatimeProject[] = raw
      .map((p) => {
        const o = p as { name?: unknown; total_seconds?: unknown; seconds?: unknown };
        return {
          name: String(o.name ?? ""),
          seconds: Number(o.total_seconds ?? o.seconds ?? 0),
        };
      })
      .filter((p) => p.name.length > 0);
    const totalSeconds = projects.reduce((sum, p) => sum + p.seconds, 0);
    return { connected: true, projects, totalSeconds };
  } catch (e) {
    console.error("[hackatime] fetch failed:", (e as Error)?.message ?? e);
    return { ...DISCONNECTED, error: "fetch_failed" };
  }
}

// Whose Hackatime account an OAuth token belongs to. The connect callback
// checks this against the Pixl account that started the flow, so a token
// for someone else's Hackatime (a consent link forwarded to another player)
// is never stored. null = couldn't tell, which callers treat as a mismatch.
const ME_PATH = "/api/v1/authenticated/me";

export function hackatimeSlackIdFrom(body: unknown): string | null {
  type Ids = { slack_id?: unknown; slack_uid?: unknown };
  const o = body as (Ids & { user?: Ids; data?: Ids }) | null;
  const raw = o?.slack_id ?? o?.slack_uid ?? o?.user?.slack_id ?? o?.user?.slack_uid ?? o?.data?.slack_id ?? o?.data?.slack_uid;
  return typeof raw === "string" && /^[A-Z0-9]{6,20}$/.test(raw) ? raw : null;
}

export async function fetchHackatimeSlackId(token: string): Promise<string | null> {
  try {
    const res = await fetch(BASE + ME_PATH, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    return hackatimeSlackIdFrom(await res.json());
  } catch (e) {
    console.error("[hackatime] identity fetch failed:", (e as Error)?.message ?? e);
    return null;
  }
}
