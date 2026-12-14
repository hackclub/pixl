import { authorizationServerResponse } from "@/lib/mcp/oauthRoutes";

// Same metadata as /.well-known/oauth-authorization-server: some MCP clients
// try OIDC discovery first and only fall back inconsistently.
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return authorizationServerResponse(req);
}
