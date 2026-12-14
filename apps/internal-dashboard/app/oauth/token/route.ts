import { audit } from "@/lib/audit";
import { accessFor } from "@/lib/guard";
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

export async function POST(req: Request): Promise<Response> {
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
