import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { accessFor } from "@/lib/guard";
import { getSession } from "@/lib/session";
import {
  CODE_TTL_MS,
  escapeHtml,
  hashCode,
  isTrustedClientRedirect,
  newCode,
  parseAuthorizeParams,
  REDIRECT_FORM_ACTION_SOURCES,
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

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Pixl</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#111}h1{font-size:1.4rem}button{font:inherit;padding:.6rem 1.1rem;border-radius:.4rem;border:1px solid #111;background:#111;color:#fff;cursor:pointer}button.secondary{background:#fff;color:#111}.muted{color:#555;font-size:.9rem}</style>
</head><body>${body}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      ...noStore,
      "content-type": "text/html; charset=utf-8",
      "x-frame-options": "DENY",
      // form-action must name the trusted redirect hosts (Claude, loopback):
      // Chrome applies this page's form-action to the redirect following the
      // consent POST, so 'self' alone would block Allow from ever returning
      // to the client. See REDIRECT_FORM_ACTION_SOURCES. The consent POST's
      // own response carries the next.config.ts CSP for /oauth/authorize
      // instead of this page's, so that config entry repeats the same
      // exemption for the redirect response itself.
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${REDIRECT_FORM_ACTION_SOURCES}; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

function errorPage(message: string, status = 400): Response {
  return page("Can't connect", `<h1>Can't connect Pixl</h1><p>${escapeHtml(message)}</p>`, status);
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
  // Client and redirect must be registered before anything is sent to them,
  // errors included, or this page becomes an open redirect.
  const parsed = parseAuthorizeParams(req.nextUrl.searchParams);
  const client = parsed.ok || parsed.redirectable ? await clientFor(req.nextUrl.searchParams) : null;
  if (!client) return errorPage("This app is not registered with Pixl. Reconnect from your app.");
  if (!parsed.ok) {
    return NextResponse.redirect(
      redirectWith(req.nextUrl.searchParams.get("redirect_uri")!, { error: parsed.error }, req.nextUrl.searchParams.get("state")),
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
      maxAge: 600,
      path: "/",
    });
    const base = baseUrl(req) ?? req.nextUrl.origin;
    return NextResponse.redirect(`${base}/api/auth/login`);
  }

  const access = await accessFor(session);
  if (!access) return errorPage("Your Hack Club account has no Pixl staff role, so it can't connect.", 403);

  const csrf = crypto.randomUUID() + crypto.randomUUID();
  const jar = await cookies();
  jar.set(CSRF_COOKIE, csrf, {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    maxAge: 600,
    path: "/oauth/authorize",
  });

  const hidden = FIELDS.map((f) => {
    const v = req.nextUrl.searchParams.get(f);
    return v === null ? "" : `<input type="hidden" name="${f}" value="${escapeHtml(v)}">`;
  }).join("");
  const host = new URL(request.redirectUri).host;
  return page(
    "Connect to Pixl",
    `<h1>Connect "${escapeHtml(client.client_name)}" to Pixl?</h1>
<p>It will be able to read Pixl as you (${escapeHtml(roleNames(access))}). It can't change anything except through the owner tools your role allows, and it never sees player personal details.</p>
<p class="muted">It will send you back to ${escapeHtml(host)}. You can revoke it any time on the Pixl MCP page.</p>
<form method="post" action="/oauth/authorize">
${hidden}<input type="hidden" name="csrf" value="${csrf}">
<button type="submit" name="decision" value="allow">Allow</button>
<button type="submit" name="decision" value="deny" class="secondary">Cancel</button>
</form>`,
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  // A form post from our own consent page always carries our Origin.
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
  if (!origin || origin !== expectedOrigin) return errorPage("This request came from somewhere else.", 403);

  const form = await req.formData();
  const get = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : null;
  };

  const jar = await cookies();
  const expected = jar.get(CSRF_COOKIE)?.value;
  jar.delete(CSRF_COOKIE);
  const csrf = get("csrf");
  if (!expected || !csrf || !safeEqual(expected, csrf)) return errorPage("This page expired. Reconnect from your app.", 403);

  const params = new URLSearchParams();
  for (const f of FIELDS) {
    const v = get(f);
    if (v !== null) params.set(f, v);
  }
  const parsed = parseAuthorizeParams(params);
  const client = parsed.ok || parsed.redirectable ? await clientFor(params) : null;
  if (!client) return errorPage("This app is not registered with Pixl. Reconnect from your app.");
  if (!parsed.ok) {
    return NextResponse.redirect(redirectWith(params.get("redirect_uri")!, { error: parsed.error }, params.get("state")));
  }
  const { request } = parsed;

  const session = await getSession();
  if (!session) return errorPage("Your sign-in expired. Reconnect from your app.", 401);
  const access = await accessFor(session);
  if (!access) return errorPage("Your Hack Club account has no Pixl staff role, so it can't connect.", 403);

  if (get("decision") !== "allow") {
    await audit({ action: "mcp.oauth_denied", result: "denied", slackId: session.slackId, target: `client:${client.client_id}` }, req);
    return NextResponse.redirect(redirectWith(request.redirectUri, { error: "access_denied" }, request.state));
  }

  const code = newCode();
  await issueCode(
    hashCode(code),
    { client_id: client.client_id, redirect_uri: request.redirectUri, code_challenge: request.codeChallenge, slack_id: session.slackId },
    CODE_TTL_MS,
  );
  await audit({ action: "mcp.oauth_approved", result: "ok", slackId: session.slackId, target: `client:${client.client_id}` }, req);
  return NextResponse.redirect(redirectWith(request.redirectUri, { code }, request.state), { headers: noStore });
}
