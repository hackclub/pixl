import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { REDIRECT_FORM_ACTION_SOURCES } from "./mcp/oauth";
import { REPORT_SCRIPT } from "./npsReport";

// Source-level pins for fixes whose logic lives in tested pure helpers but
// whose protection depends on the page/action actually calling them. Each one
// fails if the wiring is removed.
const root = join(import.meta.dir, "..");
const src = (p: string) => readFileSync(join(root, p), "utf8");

function fnBody(file: string, marker: string): string {
  const s = src(file);
  const i = s.indexOf(marker);
  if (i < 0) throw new Error(`${marker} not found in ${file}`);
  const next = s.indexOf("\nexport ", i + marker.length);
  return s.slice(i, next < 0 ? undefined : next);
}

describe("H1 public stats", () => {
  test("stats page and publicGallery never use playerLabel / real_name", () => {
    expect(src("app/stats/page.tsx")).not.toMatch(/playerLabel|real_name|email|slack/);
    const gallery = fnBody("lib/db.ts", "export async function publicGallery");
    expect(gallery).not.toMatch(/playerLabel|real_name|email|slack_id/);
    expect(gallery).toContain("publicOwnerLabel");
  });
  test("the UI test page is gone", () => {
    expect(existsSync(join(root, "app/_uitest"))).toBe(false);
  });
});

describe("H2 fulfillment", () => {
  test("buyer details are only loaded for orders the viewer may see", () => {
    const page = src("app/fulfillment/page.tsx");
    expect(page).toContain("canSeeBuyerDetails");
    expect(page).not.toMatch(/buyerDetailsByUserId\(orders\.map/);
  });
  test("label page checks the claimer and audits views", () => {
    const label = src("app/fulfillment/label/[id]/page.tsx");
    expect(label).toContain("canViewLabel(order, access)");
    expect(label).toContain('"fulfillment.label_view"');
  });
  test("grant export funding uses the same live Airtable check as the order detail", () => {
    expect(src("lib/grantExportData.ts")).toContain("liveAirtable: true");
  });
  test("selected grant downloads are owner-only and filtered server-side", () => {
    const route = src("app/api/fulfillment/grants/export/route.ts");
    expect(route).toContain('guardedRoute("api.fulfillment.grants_export", "owner"');
    expect(route).toContain('url.searchParams.getAll("ids")');
    expect(route).toContain("selectGrantRows");
    expect(route).not.toContain("export const POST");
  });
  test("order actions refuse self-dealing and foreign flags", () => {
    expect(fnBody("app/actions.ts", "export const claimOrder")).toContain("isOwnOrder");
    expect(fnBody("app/actions.ts", "export const fulfillOrder")).toContain("isOwnOrder");
    expect(fnBody("app/actions.ts", "export const flagOrderOverBudget")).toContain("canFlagOrder");
  });
});

describe("H3 review page PII", () => {
  test("builder details go through builderDetailsView", () => {
    const page = src("app/review/[id]/page.tsx");
    expect(page).toContain("builderDetailsView(access, isFinalStage");
    expect(page).not.toMatch(/isFinalStage && birthday \?/);
  });
});

describe("M1/M2 reviewer actions", () => {
  test("proposed-ban branch uses proposedBanDecision", () => {
    expect(fnBody("app/actions.ts", "export const reviewProject")).toContain("proposedBanDecision(access, verdict");
  });
  for (const name of [
    "setJournalHours",
    "updateFundingAmount",
    "skipRobertPass",
    "setProjectLevel",
    "extendHoursCutoff",
    "applySubmissionEdits",
    "toggleProjectPeak",
    "saveReviewDraft",
    "holdReview",
    "sendBackToFirstPass",
    "unshipProject",
    "updateSecondPassChecklist",
    "addProjectNote",
  ]) {
    test(`${name} authorizes the project (queue scope + self-review)`, () => {
      expect(fnBody("app/actions.ts", `export const ${name} =`)).toContain("authorizeProjectAction(access, projectId");
    });
  }
  test("setJournalHours scopes the journal to the project (IDOR)", () => {
    const body = fnBody("app/actions.ts", "export const setJournalHours =");
    expect(body.match(/\.eq\("project_id", projectId\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
  test("isOwnProject checks collaborators, pending invites included", () => {
    const s = src("app/actions.ts");
    expect(s).toMatch(/async function isOwnProject\(access: AdminAccess, ownerUserId: string, projectId: number\)/);
    expect(s).toContain("isOwnOrCollaborator(myIds, ownerUserId, collaborators)");
    const body = s.slice(s.indexOf("async function isOwnProject"), s.indexOf("function denyProjectAction"));
    expect(body).toContain('.in("status", ["pending", "accepted"])');
    const page = src("app/review/[id]/page.tsx");
    expect(page).toContain('c.status === "pending"');
  });
  test("project owners can self-review while collaborators still cannot", () => {
    const s = src("app/actions.ts");
    const authz = s.slice(s.indexOf("async function authorizeProjectAction"), s.indexOf("async function hasSelfReviewException"));
    expect(authz).toContain("isOwnProject(access, row.user_id, projectId)");
    expect(authz).toContain("isCollaboratorProject(access, row.user_id, projectId)");
    const review = fnBody("app/actions.ts", "export const reviewProject");
    expect(review).toContain("collaborator");
    expect(review).toContain("owner");
    const page = src("app/review/[id]/page.tsx");
    expect(page).toContain("const isCollaborator =");
    expect(page).not.toContain("!isOwn || access.isOwner");
  });
});

describe("builder legal names (first-pass reviewers)", () => {
  test("queue rows never carry real_name to the client ReviewTable", () => {
    expect(src("app/_components/ReviewTable.tsx")).not.toMatch(/\.real_name/);
    const db = src("lib/db.ts");
    expect(db).toContain("const QUEUE_SELECT = `${QUEUE_FIELDS.join(\", \")}, users(id, display_name, slack_id)`");
    const fields = db.slice(db.indexOf("const QUEUE_FIELDS"), db.indexOf("const QUEUE_SELECT"));
    expect(fields).not.toContain("real_name");
    expect(fields).not.toContain("*");
    for (const fn of [
      "listShippedProjects",
      "listSecondReviewProjects",
      "listReviewedProjects",
      "listSpotCheckProjects",
      "listProposedBanProjects",
    ])
      expect(fnBody("lib/db.ts", `export async function ${fn}`)).toContain(".select(QUEUE_SELECT)");
  });
  test("review and project pages name builders through builderNameFor", () => {
    for (const f of ["app/review/[id]/page.tsx", "app/projects/page.tsx", "app/projects/[id]/page.tsx"]) {
      const page = src(f);
      expect(page).toContain("builderNameFor(access");
      expect(page).not.toMatch(/users\??\.real_name \|\|/);
    }
  });
  test("reviewer-facing review audits only get legal names when privileged", () => {
    expect(fnBody("lib/db.ts", "export async function listReviewAudits")).toContain("opts.realNames");
    expect(src("app/review/(tabs)/page.tsx")).toContain("realNames: canSeeBuilderPII(access)");
  });
});

describe("staff MCP OAuth", () => {
  test("consent page CSP is owned solely by next.config, with form-action naming the trusted redirect hosts", () => {
    // Next replaces a route handler's same-named header with the config one,
    // so the authorize route must not set a CSP of its own (it would silently
    // never be sent). The single policy lives in next.config.ts.
    const authorize = src("app/oauth/authorize/route.ts");
    expect(authorize).not.toContain("content-security-policy");
    expect(authorize).not.toContain("REDIRECT_FORM_ACTION_SOURCES");

    const config = src("next.config.ts");
    // The Docker runtime stage copies only next.config.ts, so it must never
    // import app code (that crashed every production pod on boot). The
    // form-action list is inlined and pinned here against the canonical
    // REDIRECT_FORM_ACTION_SOURCES so the duplicate cannot drift.
    expect(config).not.toMatch(/from "\.\/lib\//);
    const pathEntry = config.indexOf('source: "/:path*"');
    const oauthEntry = config.indexOf('source: "/oauth/authorize"');
    expect(pathEntry).toBeGreaterThanOrEqual(0);
    // After the global entry, so its CSP wins for this path (last header wins).
    expect(oauthEntry).toBeGreaterThan(pathEntry);
    const oauthCsp = config.slice(oauthEntry);
    expect(oauthCsp).toContain("default-src 'none'");
    expect(oauthCsp).toContain(`form-action ${REDIRECT_FORM_ACTION_SOURCES};`);
  });

  test("consent form POST keeps a real Origin and the route tolerates Origin: null", () => {
    // The global no-referrer policy turns the consent form's Origin into
    // "null", which refused every Connect. The authorize entry overrides it.
    const config = src("next.config.ts");
    const oauthEntry = config.slice(config.indexOf('source: "/oauth/authorize"'));
    expect(oauthEntry).toContain('{ key: "Referrer-Policy", value: "same-origin" }');
    const authorize = src("app/oauth/authorize/route.ts");
    expect(authorize).toContain('isSameOriginFormPost(origin, req.headers.get("sec-fetch-site"), expectedOrigin)');
    expect(authorize).not.toContain("origin !== expectedOrigin");
  });

  test("consumed-code reuse revokes same-label tokens, registration sweeps stale clients, and MCP resources are registered", () => {
    const token = src("app/oauth/token/route.ts");
    expect(token).toContain("findUsedCode(hashCode(code))");
    expect(token).toContain("revokeActiveTokensByLabel(used.slack_id");
    expect(token).toContain('"mcp.oauth_code_reuse"');
    expect(token).toContain('isAllowedScope(form.get("scope"))');

    expect(src("lib/mcp/oauthStore.ts")).toContain("interval '90 days'");

    const tools = src("lib/mcp/tools.ts");
    expect(tools).toContain('"pixl://whoami"');
    expect(tools).toContain('"pixl://stats"');
    expect(tools).toContain("escapeLikePattern(args.q)");
  });

  test("MCP endpoint is per-IP limited before auth, project reads are reviewer-or-fraud, and additive writes are not destructive", () => {
    const route = src("app/api/mcp/route.ts");
    expect(route).toContain("createKeyLimiter(600,");
    expect(route).toContain("perIpPreAuth(ip)");

    const tools = src("lib/mcp/tools.ts");
    expect(tools).toContain("requireReviewerOrFraud(access)");
    expect(tools).toContain('name: "fraud_queue"');
    expect(tools).toContain('name: "spotcheck_queue"');
    expect(tools).toContain('name: "proposed_bans_queue"');
    expect(tools).toContain("destructive: false");
    expect(tools).toContain("tool.destructive ?? true");
    // Tool refusals audit as denied, not ok.
    expect(tools).toContain('deps.onCall({ tool: tool.name, result: "denied", target })');
  });

  test("authorize redirects carry iss and registration issues client_id_issued_at", () => {
    const authorize = src("app/oauth/authorize/route.ts");
    expect(authorize).toContain("iss: issBase");
    expect(src("app/oauth/register/route.ts")).toContain("client_id_issued_at");
    expect(src("lib/mcp/oauthRoutes.ts")).toContain('scopes_supported: ["mcp"]');
  });

  test("consent GET is rate-limited per IP and the consent page states who is signing in and for how long", () => {
    const authorize = src("app/oauth/authorize/route.ts");
    expect(authorize).toContain("createKeyLimiter(60,");
    expect(authorize).toContain("perIpAuthorizeLimiter(ip)");
    expect(authorize).toContain("access.session.name");
    expect(authorize).toContain("30-day token");
    expect(authorize).toContain("prefers-color-scheme:dark");
  });

  test("login return path refuses whitespace, control characters and backslashes", () => {
    const callback = src("app/api/auth/callback/route.ts");
    expect(callback).toContain("safeReturn(returnTo)");
    expect(callback).toMatch(/\[\\s\\\\\\u0000-\\u001f\\u007f\]/);
  });

  test("issuing a code sweeps expired codes", () => {
    const store = src("lib/mcp/oauthStore.ts");
    expect(store).toContain("delete from mcp_oauth_codes where expires_at <= now()");
  });

  test("consent POST checks the CSRF token before issuing any code", () => {
    const post = fnBody("app/oauth/authorize/route.ts", "export async function POST");
    const csrfCheck = post.indexOf("safeEqual(expected, csrf)");
    const issue = post.indexOf("issueCode(");
    expect(csrfCheck).toBeGreaterThanOrEqual(0);
    expect(issue).toBeGreaterThan(csrfCheck);
  });

  test("token endpoint verifies before consuming, and minting replaces the same-host OAuth token", () => {
    const token = src("app/oauth/token/route.ts");
    // Unauthenticated exchange attempts are limited per client IP before any exchange work.
    expect(token).toContain("createKeyLimiter(30,");
    expect(token).toContain("clientIp(");
    const post = fnBody("app/oauth/token/route.ts", "export async function POST");
    expect(post.indexOf("perIpTokenLimiter(ip)")).toBeLessThan(post.indexOf("exchange(req)"));
    // The cap is pre-checked before the code is consumed, and unexpected
    // failures map to server_error without the raw error.
    expect(token.indexOf("activeCountExcludingLabel(")).toBeLessThan(token.indexOf("consumeCode(hashCode(code))"));
    expect(token).toContain('oauthError("server_error"');
    const find = token.indexOf("findCode(hashCode(code))");
    const verify = token.indexOf("codeMatches(candidate");
    const consume = token.indexOf("consumeCode(hashCode(code))");
    const mint = token.indexOf("createTokenReplacingLabel(");
    expect(find).toBeGreaterThanOrEqual(0);
    expect(verify).toBeGreaterThan(find);
    expect(consume).toBeGreaterThan(verify);
    expect(mint).toBeGreaterThan(consume);
    expect(token).toContain("oauthTokenLabel(redirectUri)");
  });

  test("registration is limited per client IP (with a global ceiling) and audited", () => {
    const register = src("app/oauth/register/route.ts");
    expect(register).toContain("clientIp(");
    // Generous per-IP budget: Claude.ai registers from shared egress IPs.
    expect(register).toContain("createKeyLimiter(100,");
    expect(register).toContain("createKeyLimiter(300,");
    expect(register).toContain('"mcp.oauth_register"');
    expect(register).not.toContain("createTokenLimiter(30");
    // client_name is optional (RFC 7591 default), body size is capped.
    expect(register).toContain('"Pixl MCP client"');
    expect(register).not.toContain("client_name is required");
    expect(register).toContain("16_384");
  });

  test("consent POST redirects are 303, the CSRF cookie is deleted with its own path, and failures are audited", () => {
    const post = fnBody("app/oauth/authorize/route.ts", "export async function POST");
    // NextResponse.redirect defaults to 307, which replays the POST (CSRF
    // token included) to the client's callback; 303 forces a GET.
    expect(post.match(/status: 303/g)?.length).toBe(3);
    expect(post).toContain('jar.delete({ name: CSRF_COOKIE, path: "/oauth/authorize" })');
    expect(post).toContain('"mcp.oauth_csrf"');
    expect(post).toContain("status: 303, headers: noStore");
  });

  test("revocation endpoint exists, is advertised, and OIDC discovery serves the same metadata", () => {
    const revoke = src("app/oauth/revoke/route.ts");
    expect(revoke).toContain("findTokenByHash(hashToken(presented))");
    expect(revoke).toContain("revokeToken(row.id, row.slack_id, false)");
    expect(revoke).toContain('"mcp.oauth_revoke"');
    expect(src("lib/mcp/oauthRoutes.ts")).toContain("revocation_endpoint");
    expect(src("app/.well-known/openid-configuration/route.ts")).toContain("authorizationServerResponse(req)");
    expect(src("app/.well-known/oauth-authorization-server/route.ts")).toContain("authorizationServerResponse(req)");
  });

  test("MCP 401 challenge never depends on a throwing baseUrl()", () => {
    const mcp = src("app/api/mcp/route.ts");
    expect(mcp).toContain("mcpWwwAuthenticate(request)");
    expect(mcp).not.toContain("baseUrl()");
    expect(src("app/.well-known/oauth-authorization-server/route.ts")).toContain("authorizationServerResponse(req)");
    // Both protected-resource metadata routes share one implementation.
    for (const f of [
      "app/.well-known/oauth-protected-resource/route.ts",
      "app/.well-known/oauth-protected-resource/api/mcp/route.ts",
    ]) {
      expect(src(f)).toContain("protectedResourceResponse(req)");
    }
    expect(src("lib/mcp/oauthRoutes.ts")).toContain("export function protectedResourceResponse");
  });
});

describe("routes", () => {
  test("ticket routes validate ts", () => {
    for (const r of ["resolve", "reply", "thread"])
      expect(src(`app/api/tickets/[ts]/${r}/route.ts`)).toContain("isValidTicketTs(ts)");
    expect(src("lib/tickets.ts")).toContain("encodeURIComponent(ts)");
  });
  test("guardedRoute and logout enforce the CSRF origin check", () => {
    expect(fnBody("lib/guard.ts", "export function guardedRoute")).toContain("csrfRejection(request.method");
    expect(src("app/api/auth/logout/route.ts")).toContain("csrfRejection(");
    expect(src("app/api/tickets/[ts]/reply/route.ts")).toContain("requireJson: true");
  });
  test("cron routes compare the secret in constant time", () => {
    for (const r of ["queue-health", "robert-sync"]) {
      const s = src(`app/api/cron/${r}/route.ts`);
      expect(s).toContain("bearerMatches(");
      expect(s).not.toContain("!== `Bearer ${secret}`");
    }
  });
  test("audit meta never stores raw error messages", () => {
    const g = src("lib/guard.ts");
    expect(g).not.toMatch(/\.message/);
    expect(g).toContain("errorCode(e)");
  });
  test("oauth state and session cookies are Secure", () => {
    expect(src("app/api/auth/login/route.ts")).toMatch(/secure: true/);
    expect(src("lib/session.ts")).toContain("secure: secureCookies()");
  });
  test("dashboard headers restrict external scripts and sensitive referrers", () => {
    const config = src("next.config.ts");
    expect(config).toContain("script-src 'self'");
    expect(config).toContain("object-src 'none'");
    expect(config).toContain("base-uri 'self'");
    expect(config).toContain("form-action 'self'");
    expect(config).toContain("Referrer-Policy");
  });

  test("shop image URL fetch is pinned and capped", () => {
    const body = fnBody("app/actions.ts", "async function uploadShopImageFromUrl");
    expect(body).toContain("safeBinaryGet(");
    expect(body).not.toMatch(/await fetch\(/);
  });
});

describe("NPS HTML exports", () => {
  test("its own CSP allows only the logo, the Hack Club font and the report script", () => {
    const config = src("next.config.ts");
    const global = config.indexOf('source: "/:path*"');
    const report = config.indexOf('source: "/api/nps/export/page-:name"');
    expect(report).toBeGreaterThan(global);
    const hash = createHash("sha256").update(REPORT_SCRIPT).digest("base64");
    const csp = config.slice(report, config.indexOf("source:", report + 10));
    expect(csp).toContain(`default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src https://assets.hackclub.com; script-src 'sha256-${hash}';`);
  });

  test("the public share link serves only the report, with the same CSP and no auth bypass beyond its secret", () => {
    const config = src("next.config.ts");
    const hash = createHash("sha256").update(REPORT_SCRIPT).digest("base64");
    const at = config.indexOf('source: "/api/nps/share/:token"');
    expect(at).toBeGreaterThan(config.indexOf('source: "/:path*"'));
    const csp = config.slice(at, config.indexOf("source:", at + 10));
    expect(csp).toContain(`default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src https://assets.hackclub.com; script-src 'sha256-${hash}';`);

    const route = src("app/api/nps/share/[token]/route.ts");
    expect(route).toContain("secretsEqual(token, l.secret)");
    expect(route).toContain("l.secret.length >= 32");
    // Two links: the full report and the numbers-only stats page.
    expect(route).toContain("build: reportHtml");
    expect(route).toContain("build: statsHtml");
    // Only the name-free report: never an export that carries names.
    expect(route).not.toContain("answersHtml");
    expect(route).not.toContain("EXPORT_KINDS");
    expect(route).toContain("!r.dismissed");
    expect(route).toContain("no-store");
    expect(route).toContain("noindex");
  });
});
