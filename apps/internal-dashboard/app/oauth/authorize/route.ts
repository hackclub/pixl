import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { clientIp, errorCode } from "@/lib/auditTarget";
import { accessFor } from "@/lib/guard";
import { createKeyLimiter } from "@/lib/mcp/auth";
import { getSession } from "@/lib/session";
import {
  CODE_TTL_MS,
  escapeHtml,
  hashCode,
  isSameOriginFormPost,
  isTrustedClientRedirect,
  newCode,
  parseAuthorizeParams,
  redirectWith,
  validateRedirectUri,
  safeEqual,
} from "@/lib/mcp/oauth";
import { baseUrl, noStore } from "@/lib/mcp/oauthRoutes";
import { findClient, issueCode } from "@/lib/mcp/oauthStore";

// The consent step. A person who is not signed in is sent through the normal
// Hack Club sign-in and brought back here. A signed-in staff member sees which
// client is asking and approves or refuses it. Approving issues a single-use,
// PKCE-bound code; it does not hand out a token by itself.
export const dynamic = "force-dynamic";

const RETURN_COOKIE = "pixl_oauth_return";
const CSRF_COOKIE = "pixl_oauth_csrf";
const FIELDS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state"] as const;

// GET does a client-registry lookup per request before any auth, so bound it
// per client IP (a Connect is one or two GETs; 60/minute is generous). Same
// per-process, trusted-ingress assumptions as the other OAuth limiters.
const perIpAuthorizeLimiter = createKeyLimiter(60, 60_000);
const globalAuthorizeLimiter = createKeyLimiter(600, 60_000);

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Pixl</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#111;color-scheme:light dark}h1{font-size:1.4rem}dl{display:grid;grid-template-columns:max-content 1fr;gap:.35rem 1rem;margin:1rem 0}dt{font-weight:600}dd{margin:0}button{font:inherit;padding:.6rem 1.1rem;border-radius:.4rem;border:1px solid #111;background:#111;color:#fff;cursor:pointer}button.secondary{background:transparent;color:inherit}button:focus-visible,a:focus-visible{outline:3px solid #7aa2ff;outline-offset:2px}.muted{color:#555;font-size:.9rem}a{color:inherit}@media (prefers-color-scheme:dark){body{background:#141414;color:#eee}button{border-color:#eee;background:#eee;color:#141414}button.secondary{background:transparent;color:#eee}.muted{color:#aaa}}</style>
</head><body>${body}</body></html>`;
  // No Content-Security-Policy header here: Next replaces a route handler's
  // same-named header with the next.config.ts one for this path, so a policy
  // set here would silently never be sent. The config entry for
  // /oauth/authorize is the single, authoritative CSP for every response
  // from this route, consent page and POST redirect alike.
  return new Response(html, {
    status,
    headers: {
      ...noStore,
      "content-type": "text/html; charset=utf-8",
      "x-frame-options": "DENY",
    },
  });
}

function errorPage(message: string, status = 400): Response {
  return page(
    "Can't connect",
    `<h1>Can't connect Pixl</h1><p>${escapeHtml(message)}</p><p class="muted">If this keeps happening, reconnect from your MCP app. You can also manage tokens on the <a href="/mcp">Pixl MCP page</a>.</p>`,
    status,
  );
}

function roleNames(a: { isOwner: boolean; isReviewer: boolean; isHelper: boolean; isFulfiller: boolean }): string {
  const roles = [a.isOwner && "owner", a.isReviewer && "reviewer", a.isHelper && "helper", a.isFulfiller && "fulfiller"].filter(Boolean);
  return roles.length ? roles.join(", ") : "staff";
}

// The registered client, but only when the redirect URI is one it registered.
// Returns null for anything else, so no response ever goes to an unknown URI.
async function clientFor(sp: URLSearchParams) {
  const clientId = sp.get("client_id") ?? "";
  const redirectUri = validateRedirectUri(sp.get("redirect_uri"));
  // Re-check trust on every use, so a client registered before the host rule
  // tightened cannot keep receiving approvals.
  if (!clientId || !redirectUri || !isTrustedClientRedirect(redirectUri)) return null;
  const client = await findClient(clientId);
  return client && client.redirect_uris.includes(redirectUri) ? client : null;
}

export async function GET(req: NextRequest): Promise<Response> {
  const ip = clientIp((n) => req.headers.get(n));
  if ((ip && !perIpAuthorizeLimiter(ip)) || !globalAuthorizeLimiter("all")) {
    return errorPage("Too many authorization requests. Wait a minute, then reconnect from your app.", 429);
  }
  // Client and redirect must be registered before anything is sent to them,
  // errors included, or this page becomes an open redirect.
  const base = baseUrl(req);
  const parsed = parseAuthorizeParams(req.nextUrl.searchParams, base ? `${base}/api/mcp` : undefined);
  let client: Awaited<ReturnType<typeof clientFor>>;
  try {
    client = parsed.ok || parsed.redirectable ? await clientFor(req.nextUrl.searchParams) : null;
  } catch (e) {
    console.error("[oauth] client lookup failed", errorCode(e));
    return errorPage("Pixl is having trouble right now. Try again in a minute.", 503);
  }
  if (!client) return errorPage("This app is not registered with Pixl. Reconnect from your app.");
  if (!parsed.ok) {
    // iss (RFC 9207) names the authorization server that produced this response.
    return NextResponse.redirect(
      redirectWith(
        req.nextUrl.searchParams.get("redirect_uri")!,
        { error: parsed.error, ...(base ? { iss: base } : {}) },
        req.nextUrl.searchParams.get("state"),
      ),
    );
  }
  const { request } = parsed;

  const session = await getSession();
  if (!session) {
    // Remember where to come back to, then run the normal sign-in.
    const jar = await cookies();
    jar.set(RETURN_COOKIE, `/oauth/authorize${req.nextUrl.search}`, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      // 30 minutes: long enough to sign in and come back without the return
      // path expiring under a slow sign-in.
      maxAge: 1800,
      path: "/",
    });
    return NextResponse.redirect(`${base ?? req.nextUrl.origin}/api/auth/login`);
  }

  let access: Awaited<ReturnType<typeof accessFor>>;
  try {
    access = await accessFor(session);
  } catch (e) {
    console.error("[oauth] role lookup failed", errorCode(e));
    return errorPage("Pixl is having trouble right now. Try again in a minute.", 503);
  }
  if (!access) return errorPage("Your Hack Club account has no Pixl staff role, so it can't connect.", 403);

  const csrf = crypto.randomUUID() + crypto.randomUUID();
  const jar = await cookies();
  jar.set(CSRF_COOKIE, csrf, {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    // 30 minutes: a consent tab left open while reading should not expire
    // into a dead end. The code issued on approval still lives only 5 minutes.
    maxAge: 1800,
    path: "/oauth/authorize",
  });

  const hidden = FIELDS.map((f) => {
    const v = req.nextUrl.searchParams.get(f);
    return v === null ? "" : `<input type="hidden" name="${f}" value="${escapeHtml(v)}">`;
  }).join("");
  const host = new URL(request.redirectUri).host;
  const signedInAs = access.session.name ? `<dl><dt>Signed in as</dt><dd>${escapeHtml(access.session.name)}</dd></dl>` : "";
  const accessText = access.isOwner
    ? `Read Pixl as you (owner), including the owner write tools — pixel adjustments, player notifications and bans — each of which still needs its own confirmation before it runs. It never sees player personal details.`
    : `Read Pixl as you (${escapeHtml(roleNames(access))}). It can't change anything, and it never sees player personal details.`;
  return page(
    "Connect to Pixl",
    `<h1>Connect "${escapeHtml(client.client_name)}" to Pixl?</h1>
${signedInAs}
<dl>
<dt>App</dt><dd>${escapeHtml(client.client_name)} <span class="muted">(name provided by the app — check the address below)</span></dd>
<dt>Access</dt><dd>${accessText}</dd>
<dt>Token</dt><dd>A 30-day token for this app. Connecting again replaces the previous token for ${escapeHtml(host)}, and you can revoke it any time on the <a href="/mcp">Pixl MCP page</a>.</dd>
<dt>Returns you to</dt><dd>${escapeHtml(request.redirectUri)}</dd>
</dl>
<form method="post" action="/oauth/authorize">
${hidden}<input type="hidden" name="csrf" value="${csrf}">
<button type="submit" name="decision" value="allow">Allow</button>
<button type="submit" name="decision" value="deny" class="secondary">Cancel</button>
</form>`,
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const issBase = baseUrl(req);
  const ip = clientIp((n) => req.headers.get(n));
  if ((ip && !perIpAuthorizeLimiter(ip)) || !globalAuthorizeLimiter("all")) {
    return errorPage("Too many authorization requests. Wait a minute, then reconnect from your app.", 429);
  }
  const declaredLength = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > 16_384) {
    return errorPage("That request was too large.", 413);
  }
  // A form post from our own consent page carries our Origin, or "null"
  // with Sec-Fetch-Site: same-origin under a no-referrer policy (see
  // isSameOriginFormPost).
  const origin = req.headers.get("origin");
  const expectedOrigin = (() => {
    const base = baseUrl(req);
    if (base) {
      try {
        return new URL(base).origin;
      } catch {
        // fall through to the request's own origin
      }
    }
    return req.nextUrl.origin;
  })();
  if (!isSameOriginFormPost(origin, req.headers.get("sec-fetch-site"), expectedOrigin)) {
    return errorPage("This request came from somewhere else.", 403);
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return errorPage("That request was malformed. Reconnect from your app.", 400);
  }
  const get = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : null;
  };

  const jar = await cookies();
  const expected = jar.get(CSRF_COOKIE)?.value;
  // Delete with the cookie's own path: a bare-name delete defaults to
  // Path=/, which does not match this Path=/oauth/authorize cookie, so the
  // token would survive and be reusable for its whole lifetime.
  jar.delete({ name: CSRF_COOKIE, path: "/oauth/authorize" });
  const csrf = get("csrf");
  if (!expected || !csrf || !safeEqual(expected, csrf)) {
    // Only a mismatch against a cookie we actually issued is a signal worth
    // auditing; cookie-less junk posts are not (bounded by the limiter above).
    if (expected) {
      await audit({ action: "mcp.oauth_csrf", result: "denied", meta: { reason: "csrf_mismatch" } }, req);
    }
    return errorPage("This page expired. Reconnect from your app.", 403);
  }

  const params = new URLSearchParams();
  for (const f of FIELDS) {
    const v = get(f);
    if (v !== null) params.set(f, v);
  }
  const parsed = parseAuthorizeParams(params);
  let client: Awaited<ReturnType<typeof clientFor>>;
  try {
    client = parsed.ok || parsed.redirectable ? await clientFor(params) : null;
  } catch (e) {
    console.error("[oauth] client lookup failed", errorCode(e));
    return errorPage("Pixl is having trouble right now. Try again in a minute.", 503);
  }
  if (!client) return errorPage("This app is not registered with Pixl. Reconnect from your app.");
  // 303 (not Next's 307 default) for every redirect out of this POST: 307
  // would make the browser replay the POST — consent form body, CSRF token
  // included — to the client's callback, which typically only accepts GET.
  if (!parsed.ok) {
    return NextResponse.redirect(
      redirectWith(params.get("redirect_uri")!, { error: parsed.error, ...(issBase ? { iss: issBase } : {}) }, params.get("state")),
      { status: 303 },
    );
  }
  const { request } = parsed;

  const session = await getSession();
  if (!session) return errorPage("Your sign-in expired. Reconnect from your app.", 401);
  let access: Awaited<ReturnType<typeof accessFor>>;
  try {
    access = await accessFor(session);
  } catch (e) {
    console.error("[oauth] role lookup failed", errorCode(e));
    return errorPage("Pixl is having trouble right now. Try again in a minute.", 503);
  }
  if (!access) return errorPage("Your Hack Club account has no Pixl staff role, so it can't connect.", 403);

  if (get("decision") !== "allow") {
    await audit({ action: "mcp.oauth_denied", result: "denied", slackId: session.slackId, target: `client:${client.client_id}` }, req);
    return NextResponse.redirect(
      redirectWith(request.redirectUri, { error: "access_denied", ...(issBase ? { iss: issBase } : {}) }, request.state),
      { status: 303 },
    );
  }

  const code = newCode();
  try {
    await issueCode(
      hashCode(code),
      { client_id: client.client_id, redirect_uri: request.redirectUri, code_challenge: request.codeChallenge, slack_id: session.slackId },
      CODE_TTL_MS,
    );
  } catch (e) {
    console.error("[oauth] code issue failed", errorCode(e));
    return errorPage("Pixl is having trouble right now. Try again in a minute.", 503);
  }
  await audit({ action: "mcp.oauth_approved", result: "ok", slackId: session.slackId, target: `client:${client.client_id}` }, req);
  return NextResponse.redirect(
    redirectWith(request.redirectUri, { code, ...(issBase ? { iss: issBase } : {}) }, request.state),
    { status: 303, headers: noStore },
  );
}
