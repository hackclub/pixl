import { baseUrl, noStore } from "@/lib/mcp/oauthRoutes";

// RFC 8414 metadata. Only what this server supports: authorization code with
// PKCE S256, dynamic registration, public clients, no refresh tokens.
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  const base = baseUrl(req);
  if (!base) return Response.json({ error: "server_error" }, { status: 500, headers: noStore });
  return Response.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["mcp"],
  });
}
