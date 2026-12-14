import { authorizationServerResponse } from "@/lib/mcp/oauthRoutes";

// RFC 8414 metadata. Only what this server supports: authorization code with
// PKCE S256, dynamic registration, public clients, no refresh tokens.
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return authorizationServerResponse(req);
}
