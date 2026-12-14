import { protectedResourceResponse } from "@/lib/mcp/oauthRoutes";

// RFC 9728: tells an MCP client where the staff MCP resource is and which
// authorization server issues its tokens. Public by design.
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return protectedResourceResponse(req);
}
