import { baseUrl } from "@/lib/mcp/oauthRoutes";

// RFC 9728: tells an MCP client where the staff MCP resource is and which
// authorization server issues its tokens. Public by design.
export const dynamic = "force-dynamic";

export function GET() {
  const base = baseUrl();
  return Response.json({
    resource: `${base}/api/mcp`,
    authorization_servers: [base],
    bearer_methods_supported: ["header"],
    resource_name: "Pixl staff MCP",
  });
}
