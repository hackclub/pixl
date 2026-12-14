import { audit } from "@/lib/audit";
import { clientIp, errorCode } from "@/lib/auditTarget";
import { accessFor } from "@/lib/guard";
import { createKeyLimiter } from "@/lib/mcp/auth";
import {
  codeMatches,
  hashCode,
  isAllowedScope,
  isTrustedClientRedirect,
  OAUTH_TOKEN_TTL_DAYS,
  oauthTokenLabel,
  validateRedirectUri,
} from "@/lib/mcp/oauth";
import { MAX_ACTIVE_TOKENS } from "@/lib/mcp/tokens";
import { baseUrl, noStore, oauthError } from "@/lib/mcp/oauthRoutes";
import { activeCountExcludingLabel, createTokenReplacingLabel, revokeActiveTokensByLabel } from "@/lib/mcp/tokenStore";
import { consumeCode, findClient, findCode, findUsedCode } from "@/lib/mcp/oauthStore";

// Token endpoint: exchanges a single-use code (plus its PKCE verifier) for an
// ordinary staff MCP token. The role is checked again here, so a person who
// lost their role between approving and exchanging gets nothing.
export const dynamic = "force-dynamic";

// Unauthenticated exchange attempts are rate-limited per client IP (plus a
// high global ceiling), like registration: a legitimate exchange is one
// request per Connect, and this bounds both DB lookups from junk requests
// and verifier guesses against a leaked code inside its lifetime. Like the
// app's other limiters these buckets are per-process; the ingress shield
// remains the flood bound across instances. The IP key relies on the same
// single trusted ingress hop as audit logging (lib/auditTarget.ts); with no
// IP at all only the global ceiling applies.
const perIpTokenLimiter = createKeyLimiter(30, 60_000);
const globalTokenLimiter = createKeyLimiter(600, 60_000);

async function exchange(req: Request): Promise<Response> {
  let form: URLSearchParams;
  try {
    const text = await req.text();
    if (text.length > 8192) return oauthError("invalid_request", "Request body too large.", 413);
    form = new URLSearchParams(text);
  } catch {
    return oauthError("invalid_request", "Body must be form-encoded.");
  }
  if (form.get("grant_type") !== "authorization_code") {
    return oauthError("unsupported_grant_type", "Only authorization_code is supported.");
  }
  const code = form.get("code") ?? "";
  const verifier = form.get("code_verifier") ?? "";
  const clientId = form.get("client_id") ?? "";
  const redirectUri = validateRedirectUri(form.get("redirect_uri"));
  if (!code || code.length > 200 || !clientId || !redirectUri) {
    return oauthError("invalid_request", "code, client_id, redirect_uri and code_verifier are required.");
  }
  if (!isAllowedScope(form.get("scope"))) {
    return oauthError("invalid_scope", "Only the mcp scope is supported.");
  }
  // RFC 8707: a resource indicator naming anything other than this MCP
  // endpoint is refused (trailing slashes normalized).
  const resource = form.get("resource");
  const base = baseUrl(req);
  if (resource !== null && base && resource.replace(/\/+$/, "") !== `${base}/api/mcp`) {
    return oauthError("invalid_target", "resource must name the Pixl MCP endpoint.");
  }

  const client = await findClient(clientId);
  if (!client || !isTrustedClientRedirect(redirectUri)) return oauthError("invalid_client", "Unknown client.", 401);

  // Look the code up without burning it, and verify client, redirect and
  // PKCE verifier first: a wrong verifier (or a mistyped redirect) must not
  // consume a legitimate code. Only a verified attempt marks it used, and
  // consumeCode is atomic, so a verified code still redeems exactly once.
  const candidate = await findCode(hashCode(code));
  if (!candidate) {
    // Reuse detection (RFC 6749 §10.5): a code that was already consumed and
    // is presented again may have leaked — cut off the tokens minted for
    // this person's flow from that redirect host, then answer as usual.
    // (A legitimate retry after a lost token response lands here too; its
    // code is already dead either way, and reconnecting mints fresh.)
    const used = await findUsedCode(hashCode(code));
    if (used) {
      const revoked = await revokeActiveTokensByLabel(used.slack_id, oauthTokenLabel(used.redirect_uri));
      await audit(
        { action: "mcp.oauth_code_reuse", result: "denied", slackId: used.slack_id, target: `client:${used.client_id}`, meta: { revoked_tokens: revoked } },
        req,
      );
    }
    return oauthError("invalid_grant", "This code is unknown, used or expired.");
  }
  if (!codeMatches(candidate, clientId, redirectUri, verifier)) {
    // A real code was presented but did not match: worth an audit trail.
    // (Unknown codes above are not audited — anyone can send those.)
    await audit(
      { action: "mcp.oauth_token", result: "denied", slackId: candidate.slack_id, target: `client:${clientId}`, meta: { reason: "code_mismatch" } },
      req,
    );
    return oauthError("invalid_grant", "The code does not match this client, redirect or PKCE verifier.");
  }

  const access = await accessFor({ slackId: candidate.slack_id, name: candidate.slack_id, exp: 0 });
  if (!access) return oauthError("access_denied", "This account no longer has a Pixl staff role.", 403);

  // Pre-check the token cap BEFORE consuming the code: if manually minted
  // tokens fill it, the person can revoke one and retry this same exchange
  // instead of redoing the whole consent flow. The mint transaction still
  // enforces the cap atomically against races.
  const label = oauthTokenLabel(redirectUri);
  if ((await activeCountExcludingLabel(candidate.slack_id, label)) >= MAX_ACTIVE_TOKENS) {
    await audit({ action: "mcp.oauth_token", result: "denied", slackId: candidate.slack_id, target: `client:${clientId}`, meta: { reason: "token_limit" } }, req);
    return oauthError(
      "access_denied",
      `You already have ${MAX_ACTIVE_TOKENS} active tokens. Revoke one on the Pixl MCP page, then reconnect.`,
      403,
    );
  }

  const row = await consumeCode(hashCode(code));
  if (!row || !codeMatches(row, clientId, redirectUri, verifier)) {
    return oauthError("invalid_grant", "This code is unknown, used or expired.");
  }

  // Minting replaces this person's earlier OAuth token for the same redirect
  // host (label "OAuth: <host>"), so reconnecting past the 5-token cap keeps
  // working; manually minted tokens still count against the cap.
  let minted;
  try {
    minted = await createTokenReplacingLabel(row.slack_id, label, OAUTH_TOKEN_TTL_DAYS);
  } catch (e) {
    // Only the cap race or a database failure should reach here; neither is
    // described to the client with the raw error.
    console.error("[oauth] token mint failed", errorCode(e));
    await audit(
      { action: "mcp.oauth_token", result: "error", slackId: row.slack_id, target: `client:${clientId}`, meta: { reason: "mint_failed", error: errorCode(e) } },
      req,
    );
    return oauthError("server_error", "Could not create a token. Try connecting again.", 503);
  }

  await audit(
    { action: "mcp.oauth_token", result: "ok", slackId: row.slack_id, target: `client:${clientId}`, meta: { revoked_previous: minted.revoked } },
    req,
  );
  return Response.json(
    {
      access_token: minted.token,
      token_type: "Bearer",
      expires_in: OAUTH_TOKEN_TTL_DAYS * 24 * 60 * 60,
      scope: "mcp",
    },
    { headers: noStore },
  );
}

export async function POST(req: Request): Promise<Response> {
  const ip = clientIp((n) => req.headers.get(n));
  if ((ip && !perIpTokenLimiter(ip)) || !globalTokenLimiter("all")) {
    return Response.json(
      { error: "rate_limited", error_description: "Too many token requests. Try again later." },
      { status: 429, headers: { ...noStore, "retry-after": "60" } },
    );
  }
  try {
    return await exchange(req);
  } catch (e) {
    // Database trouble anywhere above is a JSON server_error here, never an
    // HTML 500: the client's exchanger expects OAuth error JSON. Mirrors the
    // fail-closed 503 in app/api/mcp/route.ts.
    console.error("[oauth] token endpoint failed", errorCode(e));
    return oauthError("server_error", "Could not exchange the code. Try connecting again.", 503);
  }
}
