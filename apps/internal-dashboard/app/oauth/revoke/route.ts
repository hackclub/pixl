import { audit } from "@/lib/audit";
import { clientIp, errorCode } from "@/lib/auditTarget";
import { createKeyLimiter } from "@/lib/mcp/auth";
import { noStore, oauthError } from "@/lib/mcp/oauthRoutes";
import { hashToken, tokenState } from "@/lib/mcp/tokens";
import { findTokenByHash, revokeToken } from "@/lib/mcp/tokenStore";

// RFC 7009 token revocation: a client disconnecting revokes its token here
// instead of leaving it valid server-side until expiry. Public clients, so
// possession of the token is the credential; per RFC 7009 the endpoint
// answers 200 for unknown, expired and already-revoked tokens alike, so it
// never confirms whether a token existed.
export const dynamic = "force-dynamic";

const perIpRevokeLimiter = createKeyLimiter(30, 60_000);
const globalRevokeLimiter = createKeyLimiter(600, 60_000);

export async function POST(req: Request): Promise<Response> {
  const ip = clientIp((n) => req.headers.get(n));
  if ((ip && !perIpRevokeLimiter(ip)) || !globalRevokeLimiter("all")) {
    return Response.json(
      { error: "rate_limited", error_description: "Too many revocation requests. Try again later." },
      { status: 429, headers: { ...noStore, "retry-after": "60" } },
    );
  }

  let form: URLSearchParams;
  try {
    const text = await req.text();
    if (text.length > 8192) return oauthError("invalid_request", "Request body too large.", 413);
    form = new URLSearchParams(text);
  } catch {
    return oauthError("invalid_request", "Body must be form-encoded.");
  }
  const presented = form.get("token") ?? "";
  if (!presented) return oauthError("invalid_request", "token is required.");

  try {
    const row = await findTokenByHash(hashToken(presented));
    if (row && tokenState(row, Date.now()) === "active") {
      // Revoking one's own token: the store permits it without owner rights.
      const revoked = await revokeToken(row.id, row.slack_id, false);
      if (revoked) {
        await audit(
          { action: "mcp.oauth_revoke", result: "ok", slackId: row.slack_id, target: `token:${row.id}`, meta: { label: row.label } },
          req,
        );
      }
    }
  } catch (e) {
    console.error("[oauth] revocation failed", errorCode(e));
    return oauthError("server_error", "Could not revoke the token.", 500);
  }
  return Response.json({}, { headers: noStore });
}
