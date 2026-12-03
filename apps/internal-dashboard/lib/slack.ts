import { externalDmUrl } from "@/lib/pixo";
import { callPixo, type PixoCallDeps } from "@/lib/pixoCall";

const API = "https://slack.com/api";

function botToken(): string {
  const t = process.env.SLACK_BOT_TOKEN;
  if (!t) throw new Error("SLACK_BOT_TOKEN is not set");
  return t;
}

// Some Web API methods (users.info in particular) silently fail to read
// their params from a JSON body , form-encoding is what actually works for
// every method, so that's what we send. Complex values (arrays/objects, e.g.
// chat.postMessage's `blocks`) get JSON-stringified into their form field,
// which Slack expects.
function toFormBody(body: Record<string, unknown>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null) continue;
    params.set(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  return params;
}

async function slackCall(
  method: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // slackHandle() runs inside the review page's render, so a Slack call with
  // no deadline is a render with no deadline. Same 8s the other outbound
  // calls here use.
  const res = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${botToken()}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: toFormBody(body),
    signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json()) as Record<string, unknown> & {
    ok: boolean;
    error?: string;
  };
  if (!json.ok) throw new Error(`Slack ${method} failed: ${json.error}`);
  return json;
}

const HANDLE_TTL = 10 * 60_000;

// Workspace-wide id -> profile photo map, for filling player cards.
export async function slackAvatars(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!process.env.SLACK_BOT_TOKEN) return map;
  try {
    let cursor = "";
    for (let page = 0; page < 20; page++) {
      const res = (await slackCall("users.list", { limit: 200, cursor })) as {
        members?: { id?: string; profile?: { image_512?: string; image_192?: string } }[];
        response_metadata?: { next_cursor?: string };
      };
      for (const u of res.members ?? []) {
        const img = u.profile?.image_512 || u.profile?.image_192;
        if (u.id && img) map.set(u.id, img);
      }
      cursor = res.response_metadata?.next_cursor ?? "";
      if (!cursor) break;
    }
  } catch (e) {
    console.error("slack avatars failed", (e as Error).message);
  }
  return map;
}

// Resolve a single id -> "@handle" via one users.info call (cheap and fast),
// cached per-id. This replaces crawling the whole workspace with users.list,
// which paginated up to 20 rate-limited calls and stalled the review page.
const idHandleCache = new Map<string, { at: number; handle: string | null }>();
const handleInflight = new Map<string, Promise<string | null>>();
// Stale-while-revalidate
const HANDLE_STALE_MAX = 24 * 60 * 60_000;
const HANDLE_FAIL_TTL = 30_000;

function fetchHandle(id: string): Promise<string | null> {
  const running = handleInflight.get(id);
  if (running) return running;
  const job = (async () => {
    let handle: string | null = null;
    let failed = false;
    if (process.env.SLACK_BOT_TOKEN) {
      try {
        const res = (await slackCall("users.info", { user: id })) as {
          user?: { name?: string; profile?: { display_name?: string } };
        };
        const h = res.user?.profile?.display_name || res.user?.name;
        handle = h ? `@${h}` : null;
      } catch (e) {
        failed = true;
        console.error("slack users.info failed", (e as Error).message);
      }
    }
    const prior = idHandleCache.get(id);
    if (failed && prior?.handle) return prior.handle;
    idHandleCache.set(id, { at: failed ? Date.now() - HANDLE_TTL + HANDLE_FAIL_TTL : Date.now(), handle });
    return handle;
  })().finally(() => handleInflight.delete(id));
  handleInflight.set(id, job);
  return job;
}

export async function slackHandle(id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const hit = idHandleCache.get(id);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < HANDLE_TTL) return hit.handle;
  if (hit && age < HANDLE_STALE_MAX) {
    void fetchHandle(id);
    return hit.handle;
  }
  return fetchHandle(id);
}

// Handles are decorative (a fallback when a player has no display_name), so a
// page must never wait on a cold workspace-wide lookup. Two bounds:
//  - at most MAX_COLD_LOOKUPS uncached users.info calls per call, in input
//    order (visible rows first), so a 500-row queue doesn't fire 500 requests
//    and get rate limited;
//  - a short wait, then return whatever resolved. The in-flight calls keep
//    filling the cache for the next page.
const DEFAULT_MAX_WAIT_MS = 500;
const MAX_COLD_LOOKUPS = 120;

export async function slackHandles(
  ids: (string | null | undefined)[],
  opts: { maxWaitMs?: number } = {},
): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  let coldBudget = MAX_COLD_LOOKUPS;
  const all = Promise.all(
    uniq.map(async (id) => {
      const hit = idHandleCache.get(id);
      const age = hit ? Date.now() - hit.at : Infinity;
      if (hit && age < HANDLE_TTL) {
        if (hit.handle) out.set(id, hit.handle);
        return;
      }
      if (hit && age < HANDLE_STALE_MAX) {
        void fetchHandle(id);
        if (hit.handle) out.set(id, hit.handle);
        return;
      }
      if (coldBudget-- <= 0) return;
      const h = await slackHandle(id);
      if (h) out.set(id, h);
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    all,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  return new Map(out);
}

// Cache warm-up
export function warmSlackHandles(ids: (string | null | undefined)[]): void {
  void slackHandles(ids).catch(() => {});
}

// Per-id avatar lookup (one users.info call per id, cached) - for small lists
// like the Forms tab where crawling the whole workspace via slackAvatars()
// above would be overkill.
const idAvatarCache = new Map<string, { at: number; url: string | null }>();

export async function slackAvatarsFor(
  ids: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  if (!process.env.SLACK_BOT_TOKEN) return out;
  await Promise.all(
    uniq.map(async (id) => {
      const hit = idAvatarCache.get(id);
      let url: string | null;
      if (hit && Date.now() - hit.at < HANDLE_TTL) {
        url = hit.url;
      } else {
        const profile = await getSlackUserProfile(id).catch(() => null);
        url = profile?.image192 || profile?.image512 || null;
        idAvatarCache.set(id, { at: Date.now(), url });
      }
      if (url) out.set(id, url);
    }),
  );
  return out;
}

export interface SlackUserProfile {
  id: string;
  teamId?: string;
  name?: string;
  realName?: string;
  displayName?: string;
  email?: string;
  phone?: string;
  title?: string;
  skype?: string;
  timezone?: string;
  timezoneLabel?: string;
  timezoneOffset?: number;
  statusText?: string;
  statusEmoji?: string;
  image192?: string;
  image512?: string;
  isAdmin: boolean;
  isOwner: boolean;
  isPrimaryOwner: boolean;
  isBot: boolean;
  isRestricted: boolean;
  isUltraRestricted: boolean;
  deleted: boolean;
  updated?: number;
}

// Full profile for the Slack Lookup admin tool , everything users.info hands
// back, normalized into one flat shape. Returns null on any failure (bad id,
// user_not_found, etc.) so the page can show a plain "not found" instead of
// crashing.
export async function getSlackUserProfile(id: string): Promise<SlackUserProfile | null> {
  try {
    const res = (await slackCall("users.info", { user: id })) as {
      user?: {
        id: string;
        team_id?: string;
        name?: string;
        real_name?: string;
        deleted?: boolean;
        is_admin?: boolean;
        is_owner?: boolean;
        is_primary_owner?: boolean;
        is_bot?: boolean;
        is_restricted?: boolean;
        is_ultra_restricted?: boolean;
        updated?: number;
        tz?: string;
        tz_label?: string;
        tz_offset?: number;
        profile?: {
          display_name?: string;
          real_name?: string;
          email?: string;
          phone?: string;
          title?: string;
          skype?: string;
          status_text?: string;
          status_emoji?: string;
          image_192?: string;
          image_512?: string;
        };
      };
    };
    const u = res.user;
    if (!u) return null;
    return {
      id: u.id,
      teamId: u.team_id,
      name: u.name,
      realName: u.profile?.real_name || u.real_name,
      displayName: u.profile?.display_name,
      email: u.profile?.email,
      phone: u.profile?.phone,
      title: u.profile?.title,
      skype: u.profile?.skype,
      timezone: u.tz,
      timezoneLabel: u.tz_label,
      timezoneOffset: u.tz_offset,
      statusText: u.profile?.status_text,
      statusEmoji: u.profile?.status_emoji,
      image192: u.profile?.image_192,
      image512: u.profile?.image_512,
      isAdmin: !!u.is_admin,
      isOwner: !!u.is_owner,
      isPrimaryOwner: !!u.is_primary_owner,
      isBot: !!u.is_bot,
      isRestricted: !!u.is_restricted,
      isUltraRestricted: !!u.is_ultra_restricted,
      deleted: !!u.deleted,
      updated: u.updated,
    };
  } catch (e) {
    console.error("getSlackUserProfile failed", (e as Error).message);
    return null;
  }
}

// Post to a channel as the dashboard bot (bot must be invited to the channel).
export async function postToChannel(channel: string, text: string): Promise<void> {
  await slackCall("chat.postMessage", { channel, text, unfurl_links: false });
}

// Deep link that opens (or creates) the DM with a Slack user in the Slack app.
// A user id works as an app_redirect channel and lands in the right workspace,
// unlike hackclub.slack.com/team/<id>, which opens the profile instead.
export function slackDmLink(slackUserId: string): string {
  return `https://slack.com/app_redirect?channel=${encodeURIComponent(slackUserId)}`;
}

// Relays a DM through Pixo's external DM API (POST /api/external/dm on
// apps/pixorpheus). Used whenever EXTERNAL_API_KEY is set, at EXTERNAL_DM_URL
// or Pixo's in-cluster address by default (lib/pixo.ts), never a public host.
export type PixoDmOutcome = "sent" | "offline" | "rejected";

// Never throws: Pixo being down is reported by callPixo (logged + audited).
export async function dmViaPixorpheus(
  url: string,
  key: string,
  userId: string,
  text: string,
  deps?: PixoCallDeps,
): Promise<PixoDmOutcome> {
  const r = await callPixo(
    "dm",
    url,
    {
      method: "POST",
      headers: { "x-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ userId, message: text }),
    },
    deps,
  );
  if (r.ok) return "sent";
  return r.offline ? "offline" : "rejected";
}

// Slack ids the dashboard should never DM, regardless of reason (warn,
// ban, project approve/reject, review payout, shipping tracking, ...) - this
// is the one place every dashboard-originated DM funnels through (dmOrEmail
// in lib/notify.ts also checks it directly, so it falls back to email
// instead of silently doing nothing). A short hardcoded list rather than an
// env var: a handful of specific exclusions, not a config knob meant to
// change without a code review.
export const DM_EXCLUDED_SLACK_IDS = new Set<string>(["U09HNFFLFDF"]);

// All player-facing DMs (warns, bans, project approve/reject/ban, shipping
// tracking, notices). They go out through Pixo whenever EXTERNAL_API_KEY is
// set, so players see one identity; without the key they fall back to the
// dashboard's own Slack bot (the token the tickets/avatar helpers use).
// Pixo rejects Slack control syntax (<!here>, <https://...|label>), so DM
// text here sticks to plain URLs and <@user> mentions.
// Never throws, so a DM can never break the staff action that sent it:
// resolves true when the DM went out, false otherwise (already logged). An
// excluded id is a no-op that resolves false. When Pixo is offline (stopped,
// unreachable, timed out, 5xx) the DM falls back to the dashboard's own bot;
// a DM Pixo rejected (4xx, e.g. control syntax) is not retried elsewhere.
export async function dmUser(slackUserId: string, text: string): Promise<boolean> {
  if (DM_EXCLUDED_SLACK_IDS.has(slackUserId)) return false;
  const key = process.env.EXTERNAL_API_KEY;
  if (key) {
    const outcome = await dmViaPixorpheus(externalDmUrl(), key, slackUserId, text);
    if (outcome === "sent") return true;
    if (outcome === "rejected" || !process.env.SLACK_BOT_TOKEN) return false;
  }
  try {
    // chat.postMessage with a user id as the channel opens (or reuses) the IM.
    await slackCall("chat.postMessage", { channel: slackUserId, text });
    return true;
  } catch (e) {
    console.error("dmUser: direct DM failed", (e as Error).message);
    return false;
  }
}
