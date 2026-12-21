import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Pure OAuth 2.1 helpers for the staff MCP endpoint (no DB, no Next) so they
// are unit-testable. The flow is authorization code + PKCE (S256) only, with
// dynamic client registration, public clients (no secret) and no refresh
// tokens: a person reconnects when their 30-day token runs out.

// 5 minutes: RFC 6749 caps authorization-code lifetime at 10 minutes. Long
// enough for a slow callback or a retry after a lost response; the code is
// still single-use and PKCE-bound, so the replay window stays small.
export const CODE_TTL_MS = 300_000;
export const OAUTH_TOKEN_TTL_DAYS = 30;
export const MAX_REDIRECT_URIS = 5;
export const MAX_CLIENT_NAME = 80;
export const MAX_STATE_LENGTH = 512;

export function newClientId(): string {
  return "pxc_" + randomBytes(16).toString("base64url");
}

// 256 random bits. Stored only as a SHA-256 (see hashCode).
export function newCode(): string {
  return randomBytes(32).toString("base64url");
}

export function hashCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

// Exact-match redirect URIs. Only https, or http to a loopback host (RFC 8252
// native apps). No fragments, no userinfo. Returns the normalised form, which
// is what gets stored and compared.
export function validateRedirectUri(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 300) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.hash || u.username || u.password) return null;
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol === "https:") return u.toString();
  if (u.protocol === "http:" && loopback) return u.toString();
  return null;
}

// Only Claude's own hosts (plus loopback for local apps) may register. Open
// registration to any https host would let a lookalike app collect a staff
// member's approval and receive their token.
export const TRUSTED_CLIENT_HOSTS = ["claude.ai", "claude.com"];

export function isTrustedClientRedirect(uri: string): boolean {
  const u = new URL(uri);
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol === "http:" && loopback) return true;
  return u.protocol === "https:" && TRUSTED_CLIENT_HOSTS.includes(u.hostname);
}

// CSP sources the /oauth/authorize consent page may submit its form to (and
// be redirected to after the POST). Chrome applies the originating page's
// form-action to the redirect that follows a form POST, so a plain
// form-action 'self' would block the redirect to Claude or a loopback
// callback and Connect would never finish. This list is exactly the trusted
// redirect hosts above plus loopback on any port, nothing else.
export const REDIRECT_FORM_ACTION_SOURCES = [
  "'self'",
  // Any port, matching isTrustedClientRedirect (which checks hostname only):
  // a host source without a port is not guaranteed to match a redirect to a
  // non-default port in Chrome.
  ...TRUSTED_CLIENT_HOSTS.map((h) => `https://${h}:*`),
  "http://localhost:*",
  "http://127.0.0.1:*",
  "http://[::1]:*",
].join(" ");

// Label of the mcp_tokens row an OAuth exchange mints. Reconnecting from the
// same client host revokes the earlier token under this label (see
// createTokenReplacingLabel), so the 5-token cap is never hit by reconnects.
export function oauthTokenLabel(redirectUri: string): string {
  return `OAuth: ${new URL(redirectUri).host}`;
}

// Whether a looked-up code row matches this exchange attempt: same client,
// same redirect URI and a PKCE verifier for the stored challenge. The token
// endpoint checks this BEFORE marking the code used, so a wrong verifier
// does not burn a legitimate code.
export function codeMatches(
  row: { client_id: string; redirect_uri: string; code_challenge: string },
  clientId: string,
  redirectUri: string,
  verifier: unknown,
): boolean {
  return row.client_id === clientId && row.redirect_uri === redirectUri && verifyPkce(verifier, row.code_challenge);
}

export function cleanClientName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // Strip C0/C1 controls plus format characters that can spoof the displayed
  // name: zero-width space/joiners, bidi controls (U+202A–U+202E,
  // U+2066–U+2069) and the byte-order mark.
  const name = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "")
    .trim()
    .slice(0, MAX_CLIENT_NAME);
  return name.length > 0 ? name : null;
}

// RFC 7636 S256: BASE64URL(SHA256(verifier)).
export function pkceS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function isValidChallenge(challenge: unknown): challenge is string {
  return typeof challenge === "string" && /^[A-Za-z0-9_-]{43}$/.test(challenge);
}

export function verifyPkce(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(pkceS256(verifier));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Whether a consent-form POST came from our own consent page.
//
// Browsers serialize the Origin of a POST as the literal "null" when the page
// that submitted it runs under Referrer-Policy: no-referrer (Fetch spec,
// "append a request Origin header"), which the dashboard-wide headers set.
// So "null" alone is not proof of a foreign page. In that case fall back to
// Sec-Fetch-Site, which only the browser can set: "same-origin" means the
// form was submitted from a page on this origin. A sandboxed frame or a
// foreign page that also sends Origin: null reports "cross-site" or
// "same-site", and is still refused. The CSRF cookie check runs after this.
export function isSameOriginFormPost(
  origin: string | null,
  secFetchSite: string | null,
  expectedOrigin: string,
): boolean {
  if (origin) {
    if (origin === expectedOrigin) return true;
    if (origin !== "null") return false;
  }
  return secFetchSite === "same-origin";
}

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
}

export type AuthorizeParse =
  | { ok: true; request: AuthorizeRequest }
  | { ok: false; error: string; redirectable: boolean };

const trimSlashes = (s: string) => s.replace(/\/+$/, "");

// The only scope this server issues. Absent/empty is fine (nothing asked
// for); anything naming another scope is refused rather than silently
// granted `mcp` plus ignored extras.
export function isAllowedScope(scope: string | null | undefined): boolean {
  if (!scope || scope.trim() === "") return true;
  return scope.trim().split(/\s+/).every((s) => s === "mcp");
}

// Validates the authorization request's own fields. `redirectable` says
// whether the client and redirect URI are trustworthy enough to send an error
// back to them; if not, the error must be shown to the person instead.
// When `expectedResource` is given (the MCP endpoint URL from the protected
// resource metadata), a `resource` parameter (RFC 8707) naming anything else
// is refused; a `scope` naming anything beyond the one scope we issue is
// refused either way.
export function parseAuthorizeParams(sp: URLSearchParams, expectedResource?: string): AuthorizeParse {
  const clientId = sp.get("client_id") ?? "";
  const redirectUri = validateRedirectUri(sp.get("redirect_uri"));
  if (!clientId || clientId.length > 80) return { ok: false, error: "invalid_client", redirectable: false };
  if (!redirectUri) return { ok: false, error: "invalid_redirect_uri", redirectable: false };
  if (!isAllowedScope(sp.get("scope"))) {
    return { ok: false, error: "invalid_scope", redirectable: true };
  }
  const resource = sp.get("resource");
  if (resource !== null && expectedResource && trimSlashes(resource) !== trimSlashes(expectedResource)) {
    return { ok: false, error: "invalid_target", redirectable: true };
  }
  const state = sp.get("state");
  if (state !== null && state.length > MAX_STATE_LENGTH) {
    return { ok: false, error: "invalid_request", redirectable: true };
  }
  if (sp.get("response_type") !== "code") return { ok: false, error: "unsupported_response_type", redirectable: true };
  if (sp.get("code_challenge_method") !== "S256") {
    return { ok: false, error: "invalid_request", redirectable: true };
  }
  const challenge = sp.get("code_challenge");
  if (!isValidChallenge(challenge)) return { ok: false, error: "invalid_request", redirectable: true };
  return { ok: true, request: { clientId, redirectUri, codeChallenge: challenge, state } };
}

// Builds the redirect back to the client, adding code or error plus state.
export function redirectWith(redirectUri: string, params: Record<string, string>, state: string | null): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  if (state !== null) u.searchParams.set("state", state);
  return u.toString();
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
