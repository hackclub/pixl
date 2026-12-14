import { audit } from "@/lib/audit";
import { clientIp } from "@/lib/auditTarget";
import { accessFor } from "@/lib/guard";
import { createKeyLimiter } from "@/lib/mcp/auth";
import {
  codeMatches,
  hashCode,
  isTrustedClientRedirect,
  OAUTH_TOKEN_TTL_DAYS,
  oauthTokenLabel,
  validateRedirectUri,
} from "@/lib/mcp/oauth";
import { noStore, oauthError } from "@/lib/mcp/oauthRoutes";
import { createTokenReplacingLabel } from "@/lib/mcp/tokenStore";
import { consumeCode, findClient, findCode } from "@/lib/mcp/oauthStore";

// Token endpoint: exchanges a single-use code (plus its PKCE verifier) for an
// ordinary staff MCP token. The role is checked again here, so a person who
// lost their role between approving and exchanging gets nothing.
export const dynamic = "force-dynamic";

// Unauthenticated exchange attempts are rate-limited per client IP (plus a
// high global ceiling), like registration: a legitimate exchange is one
// request per Connect, and this bounds both DB lookups from junk requests
// and verifier guesses against a leaked code inside its 60s window. Like
// the app's other limiters these buckets are per-process; the ingress
// shield remains the flood bound across instances. The IP key relies on
// the same single trusted ingress hop as audit logging (lib/auditTarget.ts).
const perIpTokenLimiter = createKeyLimiter(30, 60_000);
const globalTokenLimiter = createKeyLimiter(600, 60_000);

export async function POST(req: Request): Promise<Response> {
  const ip = clientIp((n) => req.headers.get(n)) ?? "unknown";
  if (!perIpTokenLimiter(ip) || !globalTokenLimiter("all")) {
    return Response.json(
      { error: "rate_limited", error_description: "Too many token requests. Try again later." },
      { status: 429, headers: { ...noStore, "retry-after": "60" } },
    );
  }
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await req.text());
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

  const client = await findClient(clientId);
  if (!client || !isTrustedClientRedirect(redirectUri)) return oauthError("invalid_client", "Unknown client.", 401);

  // Look the code up without burning it, and verify client, redirect and
  // PKCE verifier first: a wrong verifier (or a mistyped redirect) must not
  // consume a legitimate code. Only a verified attempt marks it used, and
  // consumeCode is atomic, so a verified code still redeems exactly once.
  const candidate = await findCode(hashCode(code));
  if (!candidate) return oauthError("invalid_grant", "This code is unknown, used or expired.");
  if (!codeMatches(candidate, clientId, redirectUri, verifier)) {
    return oauthError("invalid_grant", "The code does not match this client, redirect or PKCE verifier.");
  }

  const access = await accessFor({ slackId: candidate.slack_id, name: candidate.slack_id, exp: 0 });
  if (!access) return oauthError("access_denied", "This account no longer has a Pixl staff role.", 403);

  const row = await consumeCode(hashCode(code));
  if (!row || !codeMatches(row, clientId, redirectUri, verifier)) {
    return oauthError("invalid_grant", "This code is unknown, used or expired.");
  }

  // Minting replaces this person's earlier OAuth token for the same redirect
  // host (label "OAuth: <host>"), so reconnecting past the 5-token cap keeps
  // working; manually minted tokens still count against the cap.
  let minted;
  try {
    minted = await createTokenReplacingLabel(row.slack_id, oauthTokenLabel(redirectUri), OAUTH_TOKEN_TTL_DAYS);
  } catch (e) {
    // The only expected failure is the 5-token cap (filled by manual tokens).
    await audit({ action: "mcp.oauth_token", result: "denied", slackId: row.slack_id, target: `client:${clientId}`, meta: { reason: "token_limit" } }, req);
    return oauthError("access_denied", e instanceof Error ? e.message : "Could not create a token.", 403);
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
