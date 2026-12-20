import { Router } from "express";
import { projectCreationClosed, submissionsClosedFor } from "../submissionDeadline.js";
import { submissionDeadline } from "../config.generated.js";
import { db } from "../db/client.js";
import { runPrecheck, shouldPrecheck } from "../precheck/run.js";
import { checkReadmeLength } from "../precheck/readmeLength.js";
import { addNotification } from "./notifications.js";
import { findAllInYswsArchive } from "../ysws/archive.js";
import { buildDoubleDip, type TeamMember } from "../ysws/doubleDip.js";
import { fetchHackatimeStats, fetchTrackedSecondsBetween, normalizeHackatimeProjects, fetchTrackedSecondsSince, HACKATIME_CUTOFF } from "../hackatime/api.js";
import { dmReviewerOfResubmit, postShipToSlack, type ShipContext } from "../shipNotify.js";
import { enrollSlackPlayerInReviewChannel } from "../pixlSlack.js";
import {
  shipEligibilityBlock,
  MANUAL_ELIGIBILITY_OVERRIDE_USER_IDS,
  type HcaStateRow,
} from "../hcaEligibility.js";
import { normalizeProjectUrl, MAX_DEMO_URL_LENGTH } from "./projectUrlSafety.js";
import { allowedImageUrl, markdownImagesAllowed } from "../http/imageUrls.js";
import { isGitRepoUrl } from "./gitRepoUrl.js";
import { urlAlive } from "./urlLiveness.js";
import { recordShipForOperations } from "../operations/service.js";
import { settleTrialReward } from "./trialReward.js";
import { z } from "zod";
import { validate, v, optStr, optBool, optNum, params } from "../http/validate.js";
import { countJournalImages, journalImagesNeeded, journalTextLength } from "./journalRules.js";
import { withWritableJournalProject } from "./journalLock.js";
import { approvedUpdateReviewResetFields, approvedUpdateShipState } from "./projectReviewCycle.js";
import { mustPreserveApprovedProjectTerms } from "../earnedProject.js";

const router = Router();

// Shapes and size bounds for project writes; parseProjectBody below still
// does the trimming, clamping and URL safety checks.
const urlArray = z.array(z.string().max(2000)).max(50).nullable().optional();
const projectBody = z.object({
  name: optStr(1000),
  description: optStr(20_000),
  repoUrl: optStr(20_000),
  demoUrl: optStr(20_000),
  imageUrl: optStr(20_000),
  usedAi: optBool,
  aiNotes: optStr(20_000),
  projectType: optStr(64),
  isGame: optBool,
  kind: optStr(32),
  needsFunding: optBool,
  fundingUsd: optNum,
  cartScreenshotUrls: urlArray,
  finishedBuild: optBool,
  otherYsws: optBool,
  otherYswsNotes: optStr(20_000),
  hackatimeProjects: z.array(z.string().max(200)).max(200).nullable().optional(),
  level: optNum,
  sidequestId: optNum,
});
const journalBody = z.object({ content: optStr(50_000), title: optStr(1000), hours: optNum });

// The date a project's Hackatime hours count from: the event cutoff, or the
// earlier date a reviewer extended it to (projects.hours_extended_since).
function projectCutoffUnix(extendedSince: string | null | undefined): number {
  const ms = extendedSince ? new Date(extendedSince).getTime() : NaN;
  return Number.isFinite(ms) && ms < HACKATIME_CUTOFF * 1000 ? Math.floor(ms / 1000) : HACKATIME_CUTOFF;
}

// Explicit allowlist of what a raw `projects` row hands back to its own
// owner (or an accepted collaborator) - list/create/update/ship/unship all
// go through this. A denylist here kept missing new staff/admin columns as
// migrations added them (reviewing_at, the ai_review_* block, hours_extended_*,
// journal_share_token, ...) - an unlisted column is dropped by default instead,
// so a new migration can't silently start leaking. approved_hours/
// first_pass_hours are proposals until a project is actually approved, so
// they're gated here rather than left to each call site to remember.
const PLAYER_PROJECT_FIELDS = [
  "id",
  "name",
  "description",
  "repo_url",
  "demo_url",
  "image_url",
  "project_type",
  "is_game",
  "kind",
  "used_ai",
  "ai_notes",
  "hackatime_projects",
  "hackatime_seconds",
  "level",
  "needs_funding",
  "funding_usd",
  "bom_url",
  "cart_screenshot_urls",
  "finished_build",
  "other_ysws",
  "other_ysws_notes",
  "status",
  "created_at",
  "shipped_at",
  "rejected_at",
  "reject_reason",
  "review_note",
  "banned_at",
  "is_update",
  "update_notes",
  "ship_note",
  "eligibility_attested",
  "sidequest_id",
  "trial_reward_choice",
  "trial_held_px",
  "trial_prize_px",
  "join_code",
  "is_peak",
  // The date a reviewer extended this project's hours cutoff to - the owner is
  // already DMed it, and the project page needs it to count from there.
  // hours_extended_by/_note stay internal.
  "hours_extended_since",
] as const;

// viewerId is the signed-in player the row is going to. The join code is a
// bearer credential for joining the project, so only the owner ever sees it
// (collaborators get the project too, via the list); no viewerId = hidden.
export function toPlayerProject(p: Record<string, unknown>, viewerId?: string): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const field of PLAYER_PROJECT_FIELDS) safe[field] = p[field] ?? null;
  if (viewerId === undefined || p.user_id !== viewerId) safe.join_code = null;
  // Credited (possibly deflated) hours only become real once a project is
  // actually approved - a stale value from an earlier review cycle must not
  // leak back out on the very next save/ship/unship.
  const approved = p.status === "approved";
  safe.approved_hours = approved ? (p.approved_hours ?? null) : null;
  safe.first_pass_hours = approved ? (p.first_pass_hours ?? null) : null;
  // A first-pass "ban" verdict is only a PROPOSAL - it parks the project in
  // second_review (or fraud_review) for a different final reviewer to
  // confirm or overturn, the exact same status column value an ordinary
  // approved-and-awaiting-final ship sits in. The maker must not see any
  // sign that a ban is even on the table until it's actually confirmed
  // (banned_at gets set) or overturned, so this reports the status they'd
  // see for a still-in-review ship instead. See the matching event filter
  // in the /timeline route.
  //
  // !p.banned_at matters: reviewProject's ban-confirm branch clears
  // first_pass_verdict back to null, but banProject (the standalone "Ban
  // project" button, usable at any stage) sets banned_at without touching
  // first_pass_verdict at all - without this check, a project banned that
  // way would stay masked forever even though it's genuinely, permanently
  // banned. banned_at itself is never masked (see PLAYER_PROJECT_FIELDS
  // above), so this only ever widens what still counts as "not yet decided".
  if (
    (p.status === "second_review" || p.status === "fraud_review") &&
    p.first_pass_verdict === "banned" &&
    !p.banned_at
  ) {
    safe.status = "shipped";
  }
  return safe;
}

// What kind of thing the player shipped , shown to reviewers so they know how
// to judge it (a web game vs a hardware build vs a CAD model are graded
// differently). Kept in sync with the dropdown in apps/game/web/projects.
const PROJECT_TYPES = [
  "web",
  "windows",
  "mac",
  "linux",
  "cross_platform",
  "python",
  "android",
  "ios",
  "hardware",
  "cad",
  "other",
];

// List the logged-in user's projects, newest first , their own plus any
// they're an accepted collaborator on (view/log-hours only, not editable).
router.get("/api/projects", async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const { data: owned, error } = await db
    .from("projects")
    .select("*")
    .eq("user_id", session.userId)
    .is("archived_at", null)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("[projects] list failed", error);
    return res.status(500).json({ ok: false });
  }

  const { data: collabRows } = await db
    .from("project_collaborators")
    .select("project_id")
    .eq("user_id", session.userId)
    .eq("status", "accepted");
  const collabProjectIds = (collabRows ?? []).map((r) => r.project_id as number);
  let collaborating: Record<string, unknown>[] = [];
  if (collabProjectIds.length > 0) {
    const { data } = await db
      .from("projects")
      .select("*")
      .in("id", collabProjectIds)
      .is("archived_at", null);
    collaborating = data ?? [];
  }

  const projects = [
    ...(owned ?? []).map((p) => ({ ...p, is_owner: true })),
    ...collaborating.map((p) => ({ ...p, is_owner: false })),
  ].sort(
    (a, b) => new Date(b.created_at as string).getTime() - new Date(a.created_at as string).getTime(),
  );
  const ids = projects.map((p) => p.id as number);
  const earned = new Map<number, number>();
  if (ids.length > 0) {
    const { data: txs } = await db
      .from("pixel_transactions")
      .select("project_id, amount")
      .in("project_id", ids)
      .in("reason", ["project_approved", "review_reverted"]);
    for (const t of txs ?? [])
      earned.set(
        t.project_id as number,
        (earned.get(t.project_id as number) ?? 0) + Number(t.amount),
      );
  }
  const journalSeconds = new Map<number, number>();
  const ownedIds = (owned ?? []).map((p) => p.id as number);
  if (ownedIds.length > 0) {
    const { data: jrows } = await db
      .from("project_journals")
      .select("project_id, hours")
      .in("project_id", ownedIds);
    for (const j of jrows ?? [])
      journalSeconds.set(
        j.project_id as number,
        (journalSeconds.get(j.project_id as number) ?? 0) + (Number(j.hours) || 0) * 3600,
      );
  }
  if (collabProjectIds.length > 0) {
    const { data: jrows } = await db
      .from("project_journals")
      .select("project_id, hours")
      .in("project_id", collabProjectIds)
      .eq("user_id", session.userId);
    for (const j of jrows ?? [])
      journalSeconds.set(
        j.project_id as number,
        (journalSeconds.get(j.project_id as number) ?? 0) + (Number(j.hours) || 0) * 3600,
      );
  }
  // Resolve the linked Trial name, and what the Trial actually hands over, for
  // any project shipped for one - so the client can show the name and (for an
  // approved ship still waiting on the reward choice) both sides of that choice
  // without a second round-trip.
  const trialName = new Map<number, string>();
  const trialPrize = new Map<number, string>();
  const trialIds = [
    ...new Set(
      projects.map((p) => p.sidequest_id as number | null).filter((x): x is number => !!x),
    ),
  ];
  if (trialIds.length > 0) {
    const { data: sqs } = await db
      .from("sidequests")
      .select("id, name, reward, prize_shop_item_id")
      .in("id", trialIds);
    const itemIds = [
      ...new Set(
        (sqs ?? [])
          .map((s) => s.prize_shop_item_id as number | null)
          .filter((x): x is number => !!x),
      ),
    ];
    const itemName = new Map<number, string>();
    if (itemIds.length > 0) {
      const { data: items } = await db.from("shop_items").select("id, name").in("id", itemIds);
      for (const i of items ?? []) itemName.set(i.id as number, i.name as string);
    }
    for (const s of sqs ?? []) {
      trialName.set(s.id as number, s.name as string);
      trialPrize.set(
        s.id as number,
        itemName.get(s.prize_shop_item_id as number) ??
          (s.reward as string) ??
          (s.name as string),
      );
    }
  }
  res.json({
    ok: true,
    projects: projects.map((p) => ({
      ...toPlayerProject(p, session.userId),
      is_owner: p.is_owner,
      pixels_earned: earned.get(p.id as number) ?? 0,
      journal_seconds: journalSeconds.get(p.id as number) ?? 0,
      sidequest_name: p.sidequest_id
        ? (trialName.get(p.sidequest_id as number) ?? null)
        : null,
      trial_prize_name: p.sidequest_id
        ? (trialPrize.get(p.sidequest_id as number) ?? null)
        : null,
    })),
  });
});

// A hardware "design" ship (project_type "cad") never got built, so a
// schematic/PCB viewer link stands in for a demo. KiCanvas is the one
// reviewers actually use for this; a Printables model page works for
// printable designs and an Onshape document link for CAD.
const DESIGN_VIEWER_HOSTS = new Set(["kicanvas.org", "printables.com", "cad.onshape.com", "onshape.com"]);
function isDesignViewerUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  return DESIGN_VIEWER_HOSTS.has(host);
}

const VIDEO_HOSTS = new Set([
  "youtube.com",
  "youtu.be",
  "vimeo.com",
  "loom.com",
  "streamable.com",
  "drive.google.com",
]);

// A hardware "build" ship must demo the physical thing actually working , a
// screenshot or a CAD viewer link doesn't show that, only a video does.
function isVideoUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  return VIDEO_HOSTS.has(host);
}

// A demo must be a playable page, not the source. A bare github.com/<user>/<repo>
// link is rejected; github *releases* pages are allowed (they host builds).
// Hardware ships are the exception: there's often no playable web page at
// all, so the repo itself (build photos, schematics, docs) is the natural
// stand-in - the stricter isDesign/finished_build checks right after this
// call still enforce a real Kicanvas link or video where those genuinely
// matter, this only lifts the generic "that's just source" rejection.
function normalizeDemoUrl(raw: string, isHardware: boolean): { error: string } | { url: string } {
  const normalized = normalizeProjectUrl(raw, MAX_DEMO_URL_LENGTH);
  if (!normalized.ok) return { error: "demo_invalid" };
  const s = normalized.url;
  if (!s) return { url: "" };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { error: "demo_invalid" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { error: "demo_invalid" };
  const host = u.hostname.replace(/^www\./, "");
  if (!isHardware && host === "github.com" && !/\/releases(\/|$)/.test(u.pathname))
    return { error: "demo_is_repo" };
  return { url: u.toString() };
}

interface ProjectFields {
  name: string;
  description: string;
  repo_url: string;
  demo_url: string;
  image_url: string;
  project_type: string;
  is_game: boolean;
  used_ai: boolean;
  ai_notes: string;
  hackatime_projects: string[];
  level: number;
  kind: string;
  needs_funding: boolean;
  funding_usd: number;
  bom_url: string;
  cart_screenshot_urls: string[];
  finished_build: boolean;
  other_ysws: boolean;
  other_ysws_notes: string;
}

// Shared field parsing/validation for create + update. Returns an error code
// on a missing name or a repo link that isn't a GitHub repository. Also used by
// the YSWS importer (src/ysws/routes.ts) to turn an archive entry into a draft.
//
// Tier ("level" in the DB) is a player self-assessment (1-4): the builder picks
// it on the project page as a starting point. Reviewers still set the FINAL tier
// via the verdict form at review, which is what payout actually uses, so this is
// only a suggestion. Clamped 1-4; anything missing/invalid falls back to 1.
export function parseProjectBody(
  body: any,
): { error: string; fields?: never } | { error?: never; fields: ProjectFields } {
  const name = String(body?.name ?? "").trim().slice(0, 120);
  if (!name) return { error: "name_required" };
  // Save accepts any ordinary link , repo/demo are only checked for being the
  // *right kind* of link (a GitHub repo, a live demo) at ship time, so people
  // can jot one down and fix it up before shipping. But a dangerous URL
  // scheme (javascript:, vbscript:, file:, data:, ...) is never acceptable at
  // any stage, ship-time or not: a draft (which never goes through ship-time
  // validation) is still exposed read-only via GET /api/explore/projects, and
  // every page that renders repo_url/demo_url puts it straight into
  // <a href=...> - HTML-escaping that value doesn't stop a dangerous scheme
  // from executing when someone clicks it. normalizeProjectUrl rejects those
  // outright instead of storing them.
  const repoUrlResult = normalizeProjectUrl(body?.repoUrl);
  if (!repoUrlResult.ok) return { error: "repo_invalid" };
  const demoUrlResult = normalizeProjectUrl(body?.demoUrl, MAX_DEMO_URL_LENGTH);
  if (!demoUrlResult.ok) return { error: "demo_invalid" };
  const repoUrl = repoUrlResult.url;
  const demoUrl = demoUrlResult.url;
  const usedAi = body?.usedAi === true;
  const aiNotes = String(body?.aiNotes ?? "").trim().slice(0, 2000);
  if (usedAi && aiNotes.length < 10) return { error: "ai_notes_required" };
  const projectType = PROJECT_TYPES.includes(String(body?.projectType))
    ? String(body?.projectType)
    : "other";
  const kind = body?.kind === "hardware" ? "hardware" : "software";
  // Funding is a hardware-only ask, held clean for software so a kind switch
  // back to software can't leave stale funding data sitting on the row.
  const needsFunding = kind === "hardware" && body?.needsFunding === true;
  const fundingUsd = needsFunding
    ? Math.min(Math.max(Number(body?.fundingUsd) || 0, 0), 100000)
    : 0;
  // BOM URLs are written only by the project-scoped upload endpoint. Accepting
  // them from this general project payload would let callers attach arbitrary
  // storage URLs without the endpoint's ownership and CSV checks.
  const bomUrl = "";
  // image_url is normally the real upload endpoint's own storage URL, but this
  // payload still accepts it directly (unlike bom_url above) - defense in
  // depth against a dangerous scheme landing here the same way repo_url/
  // demo_url could. <img src="javascript:...">  doesn't execute in modern
  // browsers, but there's no reason to store a non-http(s) value here either.
  // Only Hack Club CDN URLs (what /api/uploads returns): an arbitrary host
  // would see the IP of everyone who views the project, and could swap the
  // picture after review. See http/imageUrls.ts.
  const rawImage = String(body?.imageUrl ?? "").trim();
  const imageUrl = rawImage ? allowedImageUrl(rawImage) : "";
  if (imageUrl === null) return { error: "invalid_image_url" };
  const rawCart: unknown[] = needsFunding && Array.isArray(body?.cartScreenshotUrls)
    ? body.cartScreenshotUrls.slice(0, 10)
    : [];
  const cartScreenshotUrls: string[] = [];
  for (const u of rawCart) {
    if (typeof u === "string" && u.trim() === "") continue;
    const ok = allowedImageUrl(u);
    if (ok === null) return { error: "invalid_image_url" };
    cartScreenshotUrls.push(ok);
  }
  // Whether the physical thing actually exists and can be filmed working -
  // distinct from needsFunding, which by definition happens before a build
  // exists. Hardware-only, same reasoning as needsFunding above.
  const finishedBuild = kind === "hardware" && body?.finishedBuild === true;
  const otherYsws = body?.otherYsws === true;
  const otherYswsNotes = String(body?.otherYswsNotes ?? "").trim().slice(0, 2000);
  return {
    fields: {
      name,
      description: String(body?.description ?? "").trim().slice(0, 2000),
      repo_url: repoUrl,
      demo_url: demoUrl,
      image_url: imageUrl,
      project_type: projectType,
      is_game: body?.isGame === true,
      used_ai: usedAi,
      ai_notes: usedAi ? aiNotes : "",
      hackatime_projects: normalizeHackatimeProjects(body?.hackatimeProjects),
      level: Math.min(4, Math.max(1, Math.round(Number(body?.level)) || 1)),
      // Software vs hardware track, chosen at creation. Hardware ships don't
      // require Hackatime and go to their own review queue.
      kind,
      needs_funding: needsFunding,
      funding_usd: fundingUsd,
      bom_url: bomUrl,
      cart_screenshot_urls: cartScreenshotUrls,
      finished_build: finishedBuild,
      other_ysws: otherYsws,
      other_ysws_notes: otherYsws ? otherYswsNotes : "",
    },
  };
}

// The Trial a project is being built for is chosen at CREATION now (not at
// ship). Every active Trial is unlocked for every player - going to the NPC
// in-game first is optional, not required to link. 0 / missing = building
// their own idea.
async function resolveTrialLink(
  userId: string,
  wantSidequest: unknown,
): Promise<{ error: string } | { id: number | null }> {
  const want = Number(wantSidequest);
  if (!Number.isFinite(want) || want <= 0) return { id: null };
  const { data: quest } = await db
    .from("sidequests")
    .select("id")
    .eq("id", want)
    .eq("active", true)
    .maybeSingle();
  if (!quest) return { error: "trial_unavailable" };
  return { id: want };
}

// Create a project, optionally linked to HackTime project names.
router.post("/api/projects", validate({ query: v.noQuery, body: projectBody }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  if (projectCreationClosed()) return res.status(403).json({ ok: false, error: "project_creation_closed" });
  const parsed = parseProjectBody(req.body);
  if (parsed.error !== undefined)
    return res.status(400).json({ ok: false, error: parsed.error });

  const trial = await resolveTrialLink(session.userId, req.body?.sidequestId);
  if ("error" in trial) return res.status(400).json({ ok: false, error: trial.error });

  const { data, error } = await db
    .from("projects")
    .insert({ user_id: session.userId, ...parsed.fields, sidequest_id: trial.id })
    .select()
    .single();
  if (error) {
    console.error("[projects] create failed", error);
    return res.status(500).json({ ok: false });
  }
  void addNotification(session.userId, "Project logged", `You logged "${parsed.fields.name}".`);
  res.json({ ok: true, project: toPlayerProject(data, session.userId) });
});

// Drafts, requested changes and approved projects being prepared for their next
// update may be edited. A project already under review has frozen evidence:
// edits there would bypass the ship-time checks and invalidate the review.
export function mayEditProjectAtStatus(status: string | null | undefined): boolean {
  return status === "draft" || status === "needs_changes" || status === "approved";
}

// Update one of the user's own projects.
router.put("/api/projects/:id", validate({ query: v.noQuery, params: params({ id: v.id }), body: projectBody }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });

  const parsed = parseProjectBody(req.body);
  if (parsed.error !== undefined)
    return res.status(400).json({ ok: false, error: parsed.error });

  // The player-set tier is only a pre-review suggestion. Once a project is
  // approved its level is what lifetimeRe() weights hours by, so a player must
  // NOT be able to re-grade an approved project (that would retroactively inflate
  // their RE). Keep the existing level on approved projects; the reviewer owns it.
  const { data: cur } = await db
    .from("projects")
    .select("status, is_update, level, sidequest_id, bom_url, banned_at")
    .eq("id", id)
    .eq("user_id", session.userId)
    .maybeSingle();
  if (!cur) return res.status(404).json({ ok: false, error: "not_found" });
  if (!mayEditProjectAtStatus(cur.status as string) || cur.banned_at)
    return res.status(409).json({ ok: false, error: "project_locked_in_review" });
  const fields: Record<string, unknown> = { ...parsed.fields };
  // Old clients don't send isGame. Do not erase manually tagged projects
  // when their owners save through a cached client version.
  if (req.body?.isGame === undefined) delete fields.is_game;
  fields.bom_url = (cur as { bom_url?: string } | null)?.bom_url ?? "";

  // Trial link is picked at creation and editable while the project is a draft.
  // Same acceptance rule as create: only a Trial the player has accepted links.
  const trial = await resolveTrialLink(session.userId, req.body?.sidequestId);
  if ("error" in trial) return res.status(400).json({ ok: false, error: trial.error });
  fields.sidequest_id = trial.id;

  // Previously approved hours are still counted toward the player's RE during
  // an update review (including needs_changes). Freeze the tier AND Trial
  // link for that old work until an explicit separately modelled regrade exists.
  // New submissions in needs_changes can still edit their proposed tier.
  if (mustPreserveApprovedProjectTerms(cur.status, cur.is_update)) {
    fields.level = (cur as { level?: number }).level ?? 1;
    fields.sidequest_id = (cur as { sidequest_id?: number | null }).sidequest_id ?? null;
  }

  const { data, error } = await db
    .from("projects")
    .update(fields)
    .eq("id", id)
    .eq("user_id", session.userId)
    // Recheck at write time: a concurrent ship/review may have locked it.
    .eq("status", cur.status)
    .eq("is_update", cur.is_update)
    .is("banned_at", null)
    .select()
    .maybeSingle();
  if (!data && !error) return res.status(409).json({ ok: false, error: "project_locked_in_review" });
  if (error) {
    console.error("[projects] update failed", error);
    return res.status(500).json({ ok: false });
  }
  res.json({ ok: true, project: toPlayerProject(data, session.userId) });
});

// Preview checks the currently typed URL without saving unsaved project edits.
// The owner check and GitHub-only fetcher prevent arbitrary unauthenticated fetches.
router.post("/api/projects/:id/readme-check", validate({
  query: v.noQuery,
  params: params({ id: v.id }),
  body: z.object({ repoUrl: z.string().trim().min(1).max(500) }),
}), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });
  const id = Number(req.params.id);
  const { data: project, error } = await db.from("projects")
    .select("id")
    .eq("id", id)
    .eq("user_id", session.userId)
    .maybeSingle();
  if (error || !project) return res.status(404).json({ ok: false, error: "not_found" });
  const check = await checkReadmeLength(req.body.repoUrl as string);
  return res.json({ ok: true, ...check });
});

// Ship a project for review: draft/needs_changes -> shipped, or approved ->
// shipped again as an update (requires update notes). Requires repo, demo,
// thumbnail, and an eligibility attestation (not a school assignment or paid
// Hack Club work). Undisclosed matches against the Hack Club YSWS archive get
// a system note for the reviewer plus a mod_actions entry.
router.post("/api/projects/:id/ship", validate({ query: v.noQuery, params: params({ id: v.id }), body: z.object({ updateNotes: optStr(20000), shipNote: optStr(10000), otherYsws: optBool, otherYswsNotes: optStr(10000), acceptNoTrialPrize: optBool, eligibilityAttested: optBool }) }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });

  const { data: project, error } = await db
    .from("projects")
    .select("*")
    .eq("id", id)
    .eq("user_id", session.userId)
    .maybeSingle();
  if (error || !project) return res.status(404).json({ ok: false });

  if (project.banned_at)
    return res.status(400).json({ ok: false, error: "project_banned" });

  // Submissions closed on config.submissionDeadline; the only ship still
  // allowed is the one resubmit a project earns from a request for changes:
  // made in the 24h before the deadline -> until deadline + 48h; made after
  // the deadline -> within 24h of the request. The request time is the newest
  // needs_changes review_audits row, looked up only when it can matter.
  let changesRequestedAt: string | null = null;
  if (new Date() > submissionDeadline && project.status === "needs_changes") {
    const { data: audit, error: auditLookupError } = await db
      .from("review_audits")
      .select("created_at")
      .eq("project_id", id)
      .eq("verdict", "needs_changes")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (auditLookupError) {
      console.error("[projects] changes-requested lookup failed", auditLookupError.message);
      return res.status(500).json({ ok: false });
    }
    changesRequestedAt = (audit?.created_at as string | undefined) ?? null;
  }
  if (submissionsClosedFor(project, new Date(), submissionDeadline, changesRequestedAt))
    return res.status(403).json({
      ok: false,
      error: "submissions_closed",
      message: "Submissions have closed. A project where a reviewer requested changes can be resubmitted once: until 48 hours after the deadline if the changes were requested in the last 24 hours before it, or within 24 hours of the request if they were requested after the deadline.",
    });

  const shippable = ["draft", "needs_changes", "approved"];
  if (!shippable.includes(project.status as string) && !project.rejected_at)
    return res.status(400).json({ ok: false, error: "already_shipped" });

  const { data: hcaRow, error: hcaError } = await db
    .from("users")
    .select("hca_verification_status, hca_ysws_eligible")
    .eq("id", session.userId)
    .maybeSingle();
  if (hcaError) {
    console.error("[projects] hca state fetch failed", hcaError.message);
    return res.status(500).json({ ok: false });
  }
  const hcaBlock = shipEligibilityBlock(hcaRow as HcaStateRow | null);
  if (hcaBlock && !MANUAL_ELIGIBILITY_OVERRIDE_USER_IDS.has(session.userId))
    return res
      .status(403)
      .json({ ok: false, error: hcaBlock.error, message: hcaBlock.message, hca_status: hcaBlock.status });

  if (!project.repo_url)
    return res.status(400).json({ ok: false, error: "repo_required" });
  if (!project.demo_url)
    return res.status(400).json({ ok: false, error: "demo_required" });
  if (!String(project.description ?? "").trim())
    return res.status(400).json({ ok: false, error: "description_required" });
  if (!String(project.image_url ?? "").trim())
    return res.status(400).json({ ok: false, error: "image_required" });
  if (!String(project.description ?? "").trim())
    return res.status(400).json({ ok: false, error: "description_required" });
  // Hard exclusion under Hack Club's YSWS "Project Exceptions" , school
  // assignments and paid Hack Club work can't go into the Unified Database.
  if (req.body?.eligibilityAttested !== true)
    return res.status(400).json({ ok: false, error: "eligibility_attestation_required" });
  // URLs are only validated here, at ship time (save accepts anything).
  if (!(await isGitRepoUrl(project.repo_url as string)))
    return res.status(400).json({ ok: false, error: "repo_not_git" });
  // Fast, deterministic README gate before this project enters the queue.
  // Non-GitHub repos and temporary GitHub outages still get human review;
  // neither should become a new reason to reject a legitimate ship.
  const readmeCheck = await checkReadmeLength(project.repo_url as string);
  if (readmeCheck.status === "missing")
    return res.status(400).json({ ok: false, error: "readme_missing" });
  if (readmeCheck.status === "too_short")
    return res.status(400).json({
      ok: false,
      error: "readme_too_short",
      need: readmeCheck.minWords,
      have: readmeCheck.words,
    });
  const isHardware = project.kind === "hardware";
  const demoCheck = normalizeDemoUrl(project.demo_url as string, isHardware);
  if ("error" in demoCheck)
    return res.status(400).json({ ok: false, error: demoCheck.error });

  const [repoAlive, demoAlive] = await Promise.all([
    urlAlive(project.repo_url as string),
    urlAlive(project.demo_url as string),
  ]);
  if (!repoAlive)
    return res.status(400).json({ ok: false, error: "repo_not_found" });
  if (!demoAlive)
    return res.status(400).json({ ok: false, error: "demo_unreachable" });

  // A funded hardware ship needs the reviewer to be able to verify the ask:
  // what it's for (BOM), what it costs (cart screenshots, with shipping),
  // and how much (the dollar amount). Same "block at ship, not at save" shape
  // as the other checklist items above.
  if (isHardware && project.needs_funding) {
    if (!String(project.bom_url ?? "").trim())
      return res.status(400).json({ ok: false, error: "bom_required" });
    if (!Array.isArray(project.cart_screenshot_urls) || project.cart_screenshot_urls.length === 0)
      return res.status(400).json({ ok: false, error: "cart_screenshot_required" });
    if (!(Number(project.funding_usd) > 0))
      return res.status(400).json({ ok: false, error: "funding_amount_required" });
  }

  // A hardware "design" (CAD Models) ship never gets physically built, so a
  // schematic/PCB viewer link stands in for a demo. A kicanvas.org, printables.com or onshape.com link is
  // unambiguous proof of a design ship on its own, so it's accepted
  // regardless of project_type - don't make an unrelated dropdown (easy to
  // leave on its default) block an otherwise-legit design submission.
  // Everything else claiming to be hardware only needs a video proving the
  // physical build works once it's actually built (finished_build) - a
  // funding-only ship can't possibly have that yet, so it's not required
  // until the maker ticks that they've built the thing.
  if (isHardware) {
    const demoUrl = project.demo_url as string;
    const isDesign = project.project_type === "cad";
    if (isDesign) {
      if (!isDesignViewerUrl(demoUrl) && !isVideoUrl(demoUrl))
        return res.status(400).json({ ok: false, error: "design_demo_invalid" });
    } else if (project.finished_build && !isVideoUrl(demoUrl)) {
      return res.status(400).json({ ok: false, error: "build_demo_video_required" });
    }
  }

  const { data: userRow } = await db
    .from("users")
    .select("hackatime_token, slack_id, display_name, address_line1, address_city, address_country, address_postal")
    .eq("id", session.userId)
    .single();
  const htToken = (userRow as { hackatime_token?: string } | null)?.hackatime_token ?? null;
  const ownerSlackId = (userRow as { slack_id?: string } | null)?.slack_id ?? null;
  const ownerLabel = (userRow as { display_name?: string } | null)?.display_name || "the player";
  // A mailing address is required before shipping , same fields/shape as
  // hasAddress() in routes/profile.ts and the shop checkout gate in
  // routes/shop.ts. It comes from Hack Club Auth at login (see
  // extractAddress in routes/auth.ts), not a Pixl-side form, so a missing
  // address means the player needs to fill it in on Hack Club Auth and
  // re-log-in , not something this endpoint can fix for them.
  const addr = userRow as {
    address_line1?: string | null;
    address_city?: string | null;
    address_country?: string | null;
    address_postal?: string | null;
  } | null;
  const hasAddress =
    !!String(addr?.address_line1 ?? "").trim() &&
    !!String(addr?.address_city ?? "").trim() &&
    !!String(addr?.address_country ?? "").trim() &&
    !!String(addr?.address_postal ?? "").trim();
  if (!hasAddress)
    return res.status(400).json({ ok: false, error: "address_required" });

  const stats = await fetchHackatimeStats(htToken);
  // Software must have a working Hackatime connection; hardware treats Hackatime
  // as optional (journal hours can stand in), so a hardware ship never fails on
  // Hackatime being unavailable.
  if (!isHardware && !stats.connected && stats.error)
    return res.status(502).json({ ok: false, error: "hackatime_unavailable" });
  const linked = (project.hackatime_projects as string[]) ?? [];
  // Only hours logged from the cutoff onward count , see HACKATIME_CUTOFF -
  // unless a reviewer extended this project's cutoff (dashboard's
  // extendHoursCutoff), in which case recomputing from the default here would
  // both block the ship and overwrite the extended hackatime_seconds below.
  const htSeconds = await fetchTrackedSecondsSince(
    ownerSlackId,
    htToken,
    linked,
    projectCutoffUnix(project.hours_extended_since as string | null),
  );
  // Hardware also counts journalled hours toward the tracked total, so journals
  // alone can carry a hardware ship; the total is journal + Hackatime. Software
  // stays Hackatime-only for its floor, but its journals still count toward
  // what the review page shows (see claimSeconds below).
  const { data: jrows } = await db
    .from("project_journals")
    .select("hours")
    .eq("project_id", id)
    .eq("user_id", session.userId);
  const jhours = ((jrows ?? []) as { hours: number | null }[]).reduce(
    (s, j) => s + (Number(j.hours) || 0),
    0,
  );
  // Summing decimal hours in floating point (e.g. 0.2 + 2.7 + ...) can land
  // on something like 20.599999999999998, which * 3600 becomes a
  // non-integer number of seconds - hackatime_seconds is an integer
  // column, and Postgres rejects that outright (22P02) instead of
  // truncating it, which is exactly what broke shipping project 251.
  const ownerJournalSeconds = Math.round(jhours * 3600);
  const journalSeconds = isHardware ? ownerJournalSeconds : 0;
  const trackedSeconds = htSeconds + journalSeconds;
  // The owner's claim as the review page totals it (Hackatime + journals for
  // both kinds), so the double-dip cap is against the number a reviewer sees.
  const claimSeconds = htSeconds + ownerJournalSeconds;
  // Software needs at least an hour of tracked time to ship; hardware has no
  // floor here - a build can be legitimately quick, and the BOM/cart/funding
  // checks above (plus review) are what actually gate a funded hardware ship.
  if (!isHardware && trackedSeconds < 3600)
    return res.status(400).json({ ok: false, error: "hackatime_hours_required" });

  // Refresh each accepted collaborator's own tracked hours (their own
  // Hackatime account, filtered by the projects *they* linked) so review-time
  // crediting has up-to-date numbers per person. Purely informational , it
  // never gates whether this ship goes through.
  const { data: collaborators } = await db
    .from("project_collaborators")
    .select("id, user_id, hackatime_projects")
    .eq("project_id", id)
    .eq("status", "accepted");
  // Fed into buildDoubleDip below so a matched prior submission's per-person
  // hours can be checked against each current collaborator's OWN tracked
  // time, not just the owner's - see TeamMember in ysws/doubleDip.ts.
  const collaboratorTeam: TeamMember[] = [];
  if (collaborators && collaborators.length > 0) {
    const collaboratorIds = collaborators.map((c) => c.user_id as string);
    const { data: collabUsers } = await db
      .from("users")
      .select("id, hackatime_token, slack_id, display_name")
      .in("id", collaboratorIds);
    const tokenFor = new Map(
      (collabUsers ?? []).map((u) => [u.id as string, u.hackatime_token as string | null]),
    );
    const slackFor = new Map(
      (collabUsers ?? []).map((u) => [u.id as string, u.slack_id as string | null]),
    );
    const nameFor = new Map(
      (collabUsers ?? []).map((u) => [u.id as string, u.display_name as string | null]),
    );
    await Promise.all(
      collaborators.map(async (c) => {
        const collabLinked = (c.hackatime_projects as string[]) ?? [];
        const collabSlackId = slackFor.get(c.user_id as string) ?? null;
        const collabSeconds = await fetchTrackedSecondsSince(
          collabSlackId,
          tokenFor.get(c.user_id as string) ?? null,
          collabLinked,
        );
        await db
          .from("project_collaborators")
          .update({ hackatime_seconds: collabSeconds })
          .eq("id", c.id);
        collaboratorTeam.push({
          slackId: collabSlackId ?? "",
          label: nameFor.get(c.user_id as string) || "a collaborator",
          claimedHours: Math.round(((collabSeconds ?? 0) / 3600) * 10) / 10,
        });
      }),
    );
  }

  const { startsUpdate, isUpdate } = approvedUpdateShipState(project as { status: string; is_update?: boolean | null; rejected_at?: string | null });
  const updateNotes = String(req.body?.updateNotes ?? "").trim().slice(0, 8000);
  const shipNote = String(req.body?.shipNote ?? "").trim().slice(0, 2000);
  if (startsUpdate && !updateNotes)
    return res.status(400).json({ ok: false, error: "update_notes_required" });
  if (startsUpdate && updateNotes.length < 100)
    return res.status(400).json({ ok: false, error: "update_notes_too_short" });
  const userDisclosedOtherYsws = req.body?.otherYsws === true;
  const otherYsws = userDisclosedOtherYsws || !!project.imported_ysws_entry_id;
  const otherYswsNotes = String(req.body?.otherYswsNotes ?? "").trim().slice(0, 2000);
  if (userDisclosedOtherYsws && !otherYswsNotes)
    return res.status(400).json({ ok: false, error: "other_ysws_notes_required" });
  if (userDisclosedOtherYsws && otherYswsNotes.length < 100)
    return res.status(400).json({ ok: false, error: "other_ysws_notes_too_short" });

  // The Trial link was chosen at creation (project.sidequest_id). Re-validate it
  // here and enforce the Trial's minimum hours against the tracked total above
  // (journal + Hackatime for hardware). If the Trial was since deleted/deactivated
  // or the minimum isn't met, the ship still goes through as the player's own idea.
  const wantSidequest = Number(project.sidequest_id);
  let sidequestId: number | null = null;
  if (Number.isFinite(wantSidequest) && wantSidequest > 0) {
    const { data: trial } = await db
      .from("sidequests")
      .select("name, min_hours")
      .eq("id", wantSidequest)
      .eq("active", true)
      .maybeSingle();
    if (!trial)
      return res.status(400).json({ ok: false, error: "trial_unavailable" });
    sidequestId = wantSidequest;

    // A Trial can carry a minimum tracked-hours requirement (nullable = no
    // gate, e.g. Trials seeded before this existed). Checked against the same
    // trackedSeconds the normal 1h ship floor uses below.
    const minHours = trial?.min_hours != null ? Number(trial.min_hours) : null;
    if (minHours != null && trackedSeconds < minHours * 3600) {
      // The player can choose to ship anyway (client shows this as an explicit
      // confirm) - they keep the pixels for the hours they actually worked,
      // they just don't get credited toward this Trial (no prize), same as
      // shipping their own idea. Ask once, then respect acceptNoTrialPrize.
      if (req.body?.acceptNoTrialPrize !== true) {
        return res.status(400).json({
          ok: false,
          error: "trial_hours_below_minimum",
          need: minHours,
          have: Math.round((trackedSeconds / 3600) * 10) / 10,
        });
      }
      sidequestId = null;
    }
  }

  const matches = await findAllInYswsArchive(
    project.repo_url as string,
    project.demo_url as string,
  );
  const { systemNote, flagDetail } = buildDoubleDip({
    project: {
      name: project.name as string,
      imported_ysws_entry_id: (project.imported_ysws_entry_id as string | null) ?? null,
      imported_from_ysws: (project.imported_from_ysws as string | null) ?? null,
      imported_ysws_hours: project.imported_ysws_hours != null
        ? Number(project.imported_ysws_hours)
        : null,
      imported_ysws_approved_at: (project.imported_ysws_approved_at as string | null) ?? null,
    },
    matches,
    otherYsws,
    trackedSeconds: claimSeconds,
    collaborators: collaboratorTeam,
    ownerLabel,
    ownerSlackId,
  });
  if (flagDetail) {
    const { error: flagError } = await db.from("mod_actions").insert({
      user_id: session.userId,
      action: "double_dip_flag",
      detail: flagDetail,
      actor: "system",
    });
    if (flagError) console.error("[projects] double dip log failed", flagError);
  }

  // The AI pre-check (src/precheck/run.ts) runs after the response; this
  // timestamp is its run token and keeps the project out of the review queue
  // until it finishes (or for a few minutes at most).
  const precheck = shouldPrecheck(project.repo_url as string);
  const precheckStartedAt = new Date().toISOString();
  const { data, error: updateError } = await db
    .from("projects")
    .update({
      status: "shipped",
      shipped_at: new Date().toISOString(),
      ai_review_status: precheck ? "pending" : "disabled",
      ai_review_started_at: precheck ? precheckStartedAt : null,
      // Set once on the first ship and never reset, so the review table can
      // show the total wait (shipped_at restarts on every reship).
      first_shipped_at: (project.first_shipped_at as string | null) ?? new Date().toISOString(),
      // A fix-and-reship after needs_changes already went through a first
      // pass once - it jumps the queue instead of sorting by this fresh
      // shipped_at like a brand-new submission would (same reverted_at
      // priority the dashboard's "send back to review" admin action uses,
      // see listShippedProjects in apps/dashboard/lib/db.ts). A first-ever
      // ship (draft) or an update to an already-approved project waits its
      // turn normally.
      reverted_at: project.status === "needs_changes" ? new Date().toISOString() : null,
      notify_reviewer_slack_id: "",
      review_note: "",
      review_note_by: "",
      // A fully approved project's update is a fresh review. Prior approvals
      // remain in review_audits and approved_hours/prior_approved_hours.
      // Needs-changes reships retain the three-day reviewer assignment.
      ...(startsUpdate ? approvedUpdateReviewResetFields() : {}),
      rejected_at: null,
      reject_reason: "",
      reject_by: "",
      hackatime_seconds: trackedSeconds,
      is_update: isUpdate,
      update_notes: isUpdate ? (startsUpdate ? updateNotes : String(project.update_notes ?? "")) : "",
      ship_note: shipNote,
      other_ysws: otherYsws,
      other_ysws_notes: userDisclosedOtherYsws ? otherYswsNotes : "",
      system_note: systemNote,
      // The historical Trial link must stay tied to already-paid RE on updates.
      sidequest_id: isUpdate ? project.sidequest_id : sidequestId,
      eligibility_attested: true,
      // airtable_record_id points at the row from this project's LAST
      // approval. Left alone, the dashboard's Airtable push (actions.ts:
      // pushProjectToAirtable) reuses that id forever and an update ship's
      // eventual re-approval overwrites the original ship's row instead of
      // getting its own - clear it here so a genuine update starts fresh.
      ...(startsUpdate ? { airtable_record_id: null } : {}),
      // approved_hours is the cumulative credited total and a re-approval
      // overwrites it, so freeze what was already approved at the moment of the
      // update: the update's Airtable row and the review page both need "new
      // hours = total - this" (internal-dashboard newHoursOnly). Only touched on
      // an update, so a needs_changes reship keeps the baseline.
      ...(startsUpdate ? { prior_approved_hours: Number(project.approved_hours) || 0 } : {}),
    })
    .eq("id", id)
    .eq("user_id", session.userId)
    // Atomically validate the previously checked review state, so two ship
    // requests or a racing reviewer cannot overwrite a newer transition.
    .eq("status", project.status)
    .is("banned_at", null)
    .select()
    .maybeSingle();
  if (updateError) {
    console.error("[projects] ship failed", updateError);
    return res.status(500).json({ ok: false });
  }
  if (!data) return res.status(409).json({ ok: false, error: "project_state_changed" });
  // Collaborators get their own Airtable row per approval, same rule as the
  // owner's airtable_record_id above: an update ship starts fresh rows.
  if (startsUpdate) {
    const { error: collabResetError } = await db
      .from("project_collaborators")
      .update({ airtable_record_id: null })
      .eq("project_id", id);
    if (collabResetError)
      console.error("[projects] collaborator airtable reset failed", collabResetError.message);
    // Same baseline as the owner's prior_approved_hours, per person.
    const { data: collabApprovals } = await db
      .from("project_collaborators")
      .select("id, approved_hours")
      .eq("project_id", id);
    for (const c of (collabApprovals ?? []) as { id: number; approved_hours: number | string | null }[]) {
      const { error: priorError } = await db
        .from("project_collaborators")
        .update({ prior_approved_hours: Number(c.approved_hours) || 0 })
        .eq("id", c.id);
      if (priorError)
        console.error("[projects] collaborator prior hours save failed", priorError.message);
    }
  }
  try {
    await recordShipForOperations(id, session.userId);
  } catch (e) {
    console.error("[projects] operation ship record failed", (e as Error)?.message ?? e);
  }
  void addNotification(
    session.userId,
    isUpdate ? "Update shipped" : "Project shipped",
    `"${project.name}" is in the review queue. You'll hear back here once it's reviewed.`,
  );
  void (async () => {
    const { count } = await db
      .from("review_audits")
      .select("id", { count: "exact", head: true })
      .eq("project_id", id)
      .eq("verdict", "needs_changes");
    // `project` is the row as it was BEFORE this ship cleared the review note.
    const context: ShipContext = {
      previousStatus: (project.status as string | null) ?? null,
      priorChangeRequests: count ?? 0,
      previousReviewNote: String(project.review_note ?? ""),
      previousReviewer: String(project.review_note_by ?? ""),
      usedAi: !!project.used_ai,
      aiNotes: String(project.ai_notes ?? ""),
      updateNotes: isUpdate ? updateNotes : "",
      shipNote,
    };
    await postShipToSlack(data, ownerSlackId, trackedSeconds, isUpdate, context);
  })();
  // First-ever ship: add them to the public review channel. Idempotent on the
  // bot side (already_in_channel is fine), so a retry after a failure is safe.
  if (!project.first_shipped_at && ownerSlackId) void enrollSlackPlayerInReviewChannel(ownerSlackId);
  if (project.status === "needs_changes" && project.notify_reviewer_slack_id)
    void dmReviewerOfResubmit(project.notify_reviewer_slack_id as string, data);
  if (precheck) void runPrecheck(id, precheckStartedAt);
  res.json({ ok: true, project: toPlayerProject(data, session.userId) });
});

// Withdraw a project from the review queue back to a draft so the owner can
// edit it. Only allowed before any human has weighed in ("shipped" = waiting
// for first pass, untouched) - NOT once it's in second_review/fraud_review,
// since by then a first-pass reviewer has already proposed a verdict
// (possibly a ban) and this update doesn't clear first_pass_* fields. Letting
// a maker unship+reship from that stage let them silently dodge a pending
// ban proposal: status reset to "shipped" (reshippable) while the stale
// first_pass_verdict stuck around, confusing the next reviewer instead of
// escalating to them. Found via project #176, 2026-08-25.
router.post("/api/projects/:id/unship", validate({ query: v.noQuery, params: params({ id: v.id }), body: v.empty }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });

  const { data: project } = await db
    .from("projects")
    .select("id, name, status")
    .eq("id", id)
    .eq("user_id", session.userId)
    .maybeSingle();
  if (!project) return res.status(404).json({ ok: false });
  if (project.status !== "shipped")
    return res.status(400).json({ ok: false, error: "not_in_review" });

  const { data, error } = await db
    .from("projects")
    .update({
      status: "draft",
      shipped_at: null,
      review_note: "",
      review_note_by: "",
      reviewing_by: "",
      reviewing_at: null,
    })
    .eq("id", id)
    .eq("user_id", session.userId)
    .eq("status", "shipped")
    .select()
    .maybeSingle();
  if (error) {
    console.error("[projects] unship failed", error);
    return res.status(500).json({ ok: false });
  }
  if (!data) return res.status(409).json({ ok: false, error: "project_state_changed" });
  res.json({ ok: true, project: toPlayerProject(data, session.userId) });
});

// Settle an approved Trial ship: the prize, or the pixels the payout math held
// back at approval. One or the other, once, and only by the owner - the review
// deliberately credits nothing until this lands (see reviewProject in the
// dashboard). Conditioning the update on trial_reward_choice still being
// 'pending' is what stops a double-click paying both sides.
router.post("/api/projects/:id/trial-reward", validate({ query: v.noQuery, params: params({ id: v.id }), body: z.object({ choice: optStr(16) }) }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });
  const choice = String(req.body?.choice ?? "");
  if (choice !== "item" && choice !== "pixels")
    return res.status(400).json({ ok: false, error: "bad_choice" });

  try {
    const result = await settleTrialReward(id, session.userId, choice);
    if (!result.ok) return res.status(result.error === "not_found" ? 404 : result.error === "banned" ? 403 : 400)
      .json({ ok: false, error: result.error });

    if (result.choice === "pixels") {
      void addNotification(
        session.userId,
        "Trial reward: pixels",
        `You took the pixels for "${result.trialLabel}". ${result.pixels} pixels are in your wallet.`,
      );
      return res.json({ ok: true, choice, pixels: result.pixels });
    }
    void addNotification(
      session.userId,
      "Trial reward claimed",
      result.pixels > 0
        ? `"${result.item}" is on its way for finishing "${result.trialLabel}", plus ${result.pixels} pixels for the hours past the minimum. Track the prize in your orders.`
        : `"${result.item}" is on its way for finishing "${result.trialLabel}". Track it in your orders.`,
    );
    res.json({ ok: true, choice, item: result.item, pixels: result.pixels });
  } catch (e) {
    console.error("[projects] trial reward settlement failed", e);
    res.status(500).json({ ok: false });
  }
});

// True for the project's owner, or an accepted collaborator (view/log-hours
// only , journal and timeline reads/writes are gated on this; edit/ship/
// unship/delete stay owner-only via their own direct .eq("user_id", ...)).
async function canAccessProject(userId: string, projectId: number): Promise<boolean> {
  const { data, error } = await db
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.error("[projects] ownership check failed", error);
    return false;
  }
  if (data !== null) return true;

  const { data: collab } = await db
    .from("project_collaborators")
    .select("id")
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .eq("status", "accepted")
    .maybeSingle();
  return collab !== null;
}

// List journal entries for a project the caller owns or collaborates on,
// newest first.
router.get("/api/projects/:id/journal", async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });
  if (!(await canAccessProject(session.userId, id)))
    return res.status(404).json({ ok: false });

  const { data, error } = await db
    .from("project_journals")
    .select("*")
    .eq("project_id", id)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("[projects] journal list failed", error);
    return res.status(500).json({ ok: false });
  }
  res.json({ ok: true, entries: data ?? [] });
});

// Total tracked hours for a project. For the owner: their Hackatime since
// cutoff + everyone's journal hours. For an accepted collaborator viewing
// their own project page: THEIR linked Hackatime projects (on their own
// account) + their own journal hours, not the owner's , a collaborator's own
// Hackatime link would otherwise never show up as tracked time anywhere.
router.get("/api/projects/:id/hours", async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });
  if (!(await canAccessProject(session.userId, id)))
    return res.status(404).json({ ok: false });

  const { data: project } = await db
    .from("projects")
    .select("user_id, hackatime_projects, hours_extended_since, status, shipped_at")
    .eq("id", id)
    .single();
  if (!project) return res.status(404).json({ ok: false });
  // Time logged after the ship doesn't count while it's in review: the
  // reviewer judges the snapshot taken at ship, so stop the clock there.
  const shippedUnix =
    ["shipped", "second_review", "fraud_review"].includes(String(project.status)) && project.shipped_at
      ? Math.floor(new Date(project.shipped_at as string).getTime() / 1000)
      : null;

  const isOwner = project.user_id === session.userId;
  let linked: string[];
  let hackatimeSlackId: string | null;
  let hackatimeToken: string | null;
  let journalQuery = db.from("project_journals").select("hours").eq("project_id", id);

  if (isOwner) {
    const { data: owner } = await db
      .from("users")
      .select("hackatime_token, slack_id")
      .eq("id", project.user_id as string)
      .single();
    linked = (project.hackatime_projects as string[]) ?? [];
    hackatimeSlackId = (owner as { slack_id?: string } | null)?.slack_id ?? null;
    hackatimeToken = (owner as { hackatime_token?: string } | null)?.hackatime_token ?? null;
  } else {
    const [{ data: collab }, { data: viewer }] = await Promise.all([
      db
        .from("project_collaborators")
        .select("hackatime_projects")
        .eq("project_id", id)
        .eq("user_id", session.userId)
        .eq("status", "accepted")
        .maybeSingle(),
      db.from("users").select("hackatime_token, slack_id").eq("id", session.userId).single(),
    ]);
    linked = (collab?.hackatime_projects as string[]) ?? [];
    hackatimeSlackId = (viewer as { slack_id?: string } | null)?.slack_id ?? null;
    hackatimeToken = (viewer as { hackatime_token?: string } | null)?.hackatime_token ?? null;
    journalQuery = journalQuery.eq("user_id", session.userId);
  }

  // The extension was granted on the owner's hours; collaborators keep the
  // default cutoff for their own.
  const sinceUnix = isOwner
    ? projectCutoffUnix(project.hours_extended_since as string | null)
    : HACKATIME_CUTOFF;
  const [hackatimeSeconds, { data: jrows }] = await Promise.all([
    shippedUnix === null
      ? fetchTrackedSecondsSince(hackatimeSlackId, hackatimeToken, linked, sinceUnix)
      : fetchTrackedSecondsBetween(hackatimeSlackId, hackatimeToken, linked, [
          { startUnix: sinceUnix, endUnix: shippedUnix },
        ]).then((r) => r.seconds[0] ?? 0),
    journalQuery,
  ]);
  const journalSeconds = Math.round(
    ((jrows ?? []) as { hours: number | null }[]).reduce(
      (s, j) => s + (Number(j.hours) || 0),
      0,
    ) * 3600,
  );

  res.json({
    ok: true,
    hackatimeSeconds,
    journalSeconds,
    trackedSeconds: hackatimeSeconds + journalSeconds,
  });
});

// Player-visible history for an own project: creation, current ship, and each
// review verdict with its player-facing note. Internal audit notes are never
// exposed here.
router.get("/api/projects/:id/timeline", async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });
  if (!(await canAccessProject(session.userId, id)))
    return res.status(404).json({ ok: false });

  const [{ data: proj }, { data: audits }] = await Promise.all([
    db
      .from("projects")
      .select(
        "created_at, shipped_at, status, first_pass_verdict, banned_at, robert_project_id, robert_submitted_at, robert_reviewed_at",
      )
      .eq("id", id)
      .single(),
    db
      .from("review_audits")
      .select("verdict, note, claimed_hours, approved_hours, created_at")
      .eq("project_id", id)
      .order("created_at", { ascending: true }),
  ]);

  // Same masking as toPlayerProject above - a proposed ban must look exactly
  // like an ordinary still-in-review ship until a different final reviewer
  // confirms or overturns it, not like a review already happened. !banned_at
  // matters here too - see the matching comment in toPlayerProject.
  const banProposalPending =
    (proj?.status === "second_review" || proj?.status === "fraud_review") &&
    proj?.first_pass_verdict === "banned" &&
    !proj?.banned_at;

  const events: Record<string, unknown>[] = [];
  if (proj?.created_at) events.push({ kind: "created", at: proj.created_at });
  for (const a of audits ?? []) {
    if (banProposalPending && a.verdict === "first_pass_banned") continue;
    events.push({
      kind: "review",
      at: a.created_at,
      verdict: a.verdict,
      note: a.note ?? "",
      claimedHours: a.claimed_hours ?? null,
      // Credited (possibly deflated) hours are only real once a project is
      // actually approved , first-pass hours are just a proposal until a
      // different second-pass reviewer confirms them, and a needs_changes
      // verdict isn't final either (the next review pass can land on a
      // different number). Showing either early spoils/misleads on what the
      // player will actually be credited, so redact both until "approved".
      approvedHours:
        a.verdict === "approved" ? (a.approved_hours ?? null) : null,
    });
  }
  if (proj?.shipped_at && ["shipped", "fraud_review", "second_review"].includes(proj.status))
    events.push({ kind: "shipped", at: proj.shipped_at });

  events.sort(
    (a, b) => new Date(a.at as string).getTime() - new Date(b.at as string).getTime(),
  );
  res.json({
    ok: true,
    events,
    status: banProposalPending ? "shipped" : (proj?.status ?? null),
    // Robert (the fraud pass) is optional per event , a project only ever
    // goes through it if it was actually submitted there.
    robertUsed: banProposalPending ? false : Boolean(proj?.robert_project_id),
    fraudReviewAt: banProposalPending ? null : (proj?.robert_submitted_at ?? null),
    fraudReviewDoneAt: banProposalPending ? null : (proj?.robert_reviewed_at ?? null),
  });
});

// Journals are what a reviewer reads to judge the hours, so they freeze the
// moment a project is in review (same set as IN_REVIEW in operations/domain.ts)
// and open back up on needs_changes/approved/draft.
// Add a journal entry (markdown content + optional hours) to an own project.
router.post("/api/projects/:id/journal", validate({ query: v.noQuery, params: params({ id: v.id }), body: journalBody }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });
  if (!(await canAccessProject(session.userId, id)))
    return res.status(404).json({ ok: false });

  const content = String(req.body?.content ?? "").trim().slice(0, 5000);
  if (!content)
    return res.status(400).json({ ok: false, error: "content_required" });
  // Journal images load for every viewer, so they must be Hack Club CDN
  // uploads like every other player image (http/imageUrls.ts).
  if (!markdownImagesAllowed(content))
    return res.status(400).json({ ok: false, error: "invalid_image_url" });
  const title = String(req.body?.title ?? "").trim().slice(0, 120);
  let hours = Number(req.body?.hours ?? 0);
  if (!Number.isFinite(hours) || hours < 0) hours = 0;
  hours = Math.min(Math.round(hours * 100) / 100, 100);

  // Entries that log time need substance: at least 100 characters per hour
  // (min 100 for any logged time), so "4h" can't be a one-liner.
  if (hours > 0) {
    const need = Math.max(100, Math.round(hours * 100));
    if (journalTextLength(content) < need)
      return res.status(400).json({ ok: false, error: "journal_too_short", need, hours });
  }
  const imagesNeed = journalImagesNeeded(hours);
  const imagesHave = countJournalImages(content);
  if (imagesHave < imagesNeed)
    return res
      .status(400)
      .json({ ok: false, error: "journal_images_required", need: imagesNeed, have: imagesHave, hours });

  try {
    const result = await withWritableJournalProject(id, async (tx) => {
      const rows = await tx`insert into project_journals (project_id, user_id, content, hours, title)
        values (${id}, ${session.userId}, ${content}, ${hours}, ${title}) returning *`;
      return rows[0];
    });
    if (!result.ok) return res.status(result.reason === "not_found" ? 404 : 409)
      .json({ ok: false, error: result.reason });
    res.json({ ok: true, entry: result.value });
  } catch (e) {
    console.error("[projects] journal create failed", e);
    res.status(500).json({ ok: false });
  }
});

// Edit one of the user's own journal entries (owner-only, same as delete).
router.patch("/api/projects/:id/journal/:entryId", validate({ query: v.noQuery, params: params({ id: v.id, entryId: v.id }), body: journalBody }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  const entryId = Number(req.params.entryId);
  if (!Number.isFinite(id) || !Number.isFinite(entryId))
    return res.status(400).json({ ok: false });

  const content = String(req.body?.content ?? "").trim().slice(0, 5000);
  if (!content)
    return res.status(400).json({ ok: false, error: "content_required" });
  // Journal images load for every viewer, so they must be Hack Club CDN
  // uploads like every other player image (http/imageUrls.ts).
  if (!markdownImagesAllowed(content))
    return res.status(400).json({ ok: false, error: "invalid_image_url" });
  const title = String(req.body?.title ?? "").trim().slice(0, 120);
  let hours = Number(req.body?.hours ?? 0);
  if (!Number.isFinite(hours) || hours < 0) hours = 0;
  hours = Math.min(Math.round(hours * 100) / 100, 100);

  if (hours > 0) {
    const need = Math.max(100, Math.round(hours * 100));
    if (journalTextLength(content) < need)
      return res.status(400).json({ ok: false, error: "journal_too_short", need, hours });
  }
  const imagesNeed = journalImagesNeeded(hours);
  const imagesHave = countJournalImages(content);
  if (imagesHave < imagesNeed)
    return res
      .status(400)
      .json({ ok: false, error: "journal_images_required", need: imagesNeed, have: imagesHave, hours });

  try {
    const result = await withWritableJournalProject(id, async (tx) => {
      const rows = await tx`update project_journals
        set content = ${content}, hours = ${hours}, title = ${title}, edited_at = now()
        where id = ${entryId} and project_id = ${id} and user_id = ${session.userId}
        returning *`;
      return rows[0] ?? null;
    });
    if (!result.ok) return res.status(result.reason === "not_found" ? 404 : 409)
      .json({ ok: false, error: result.reason });
    if (!result.value) return res.status(404).json({ ok: false });
    res.json({ ok: true, entry: result.value });
  } catch (e) {
    console.error("[projects] journal edit failed", e);
    res.status(500).json({ ok: false });
  }
});

// Delete one of the user's own journal entries.
router.delete("/api/projects/:id/journal/:entryId", validate({ query: v.noQuery, params: params({ id: v.id, entryId: v.id }) }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  const entryId = Number(req.params.entryId);
  if (!Number.isFinite(id) || !Number.isFinite(entryId))
    return res.status(400).json({ ok: false });

  try {
    const result = await withWritableJournalProject(id, async (tx) => {
      await tx`delete from project_journals
        where id = ${entryId} and project_id = ${id} and user_id = ${session.userId}`;
      return true;
    });
    if (!result.ok) return res.status(result.reason === "not_found" ? 404 : 409)
      .json({ ok: false, error: result.reason });
    res.json({ ok: true });
  } catch (e) {
    console.error("[projects] journal delete failed", e);
    res.status(500).json({ ok: false });
  }
});

// Delete one of the user's own projects.
router.delete("/api/projects/:id", validate({ query: v.noQuery, params: params({ id: v.id }) }), async (req, res) => {
  const session = req.session;
  if (!session) return res.status(401).json({ ok: false });

  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false });

  const { error } = await db
    .from("projects")
    .delete()
    .eq("id", id)
    .eq("user_id", session.userId);
  if (error) {
    console.error("[projects] delete failed", error);
    return res.status(500).json({ ok: false });
  }
  res.json({ ok: true });
});

export default router;
