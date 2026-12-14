import { audit } from "@/lib/audit";
import { accessFor } from "@/lib/guard";
import { hashCode, isTrustedClientRedirect, OAUTH_TOKEN_TTL_DAYS, validateRedirectUri, verifyPkce } from "@/lib/mcp/oauth";
import { noStore, oauthError } from "@/lib/mcp/oauthRoutes";
import { createToken } from "@/lib/mcp/tokenStore";
import { consumeCode, findClient } from "@/lib/mcp/oauthStore";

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

  // Consumed before any check, so a stolen code is burned by the first try.
  const row = await consumeCode(hashCode(code));
  if (!row) return oauthError("invalid_grant", "This code is unknown, used or expired.");
  if (row.client_id !== clientId || row.redirect_uri !== redirectUri || !verifyPkce(verifier, row.code_challenge)) {
    return oauthError("invalid_grant", "The code does not match this client, redirect or PKCE verifier.");
  }

  const access = await accessFor({ slackId: row.slack_id, name: row.slack_id, exp: 0 });
  if (!access) return oauthError("access_denied", "This account no longer has a Pixl staff role.", 403);

  let minted;
  try {
    minted = await createToken(row.slack_id, `OAuth: ${new URL(redirectUri).host}`, OAUTH_TOKEN_TTL_DAYS);
  } catch (e) {
    // The only expected failure is the 5-token cap.
    await audit({ action: "mcp.oauth_token", result: "denied", slackId: row.slack_id, target: `client:${clientId}`, meta: { reason: "token_limit" } }, req);
    return oauthError("access_denied", e instanceof Error ? e.message : "Could not create a token.", 403);
  }

  await audit({ action: "mcp.oauth_token", result: "ok", slackId: row.slack_id, target: `client:${clientId}` }, req);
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
