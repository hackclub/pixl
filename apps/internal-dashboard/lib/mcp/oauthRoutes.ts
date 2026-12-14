// Shared bits for the OAuth routes: the public base URL, and the cache and
// security headers every OAuth response carries.

// The configured public base URL (BASE_URL), or null when it is unset or
// malformed. Callers that have a request fall back to that request's origin
// (see baseUrl) instead of throwing: an unset BASE_URL must never turn the
// unauthenticated MCP 401 into a 500.
export function configuredBaseUrl(): string | null {
  const base = process.env.BASE_URL?.trim();
  if (!base) return null;
  try {
    new URL(base);
  } catch {
    return null;
  }
  return base.replace(/\/+$/, "");
}

export function baseUrl(req?: Request | null): string | null {
  const configured = configuredBaseUrl();
  if (configured) return configured;
  if (!req) return null;
  try {
    return new URL(req.url).origin;
  } catch {
    return null;
  }
}

// The WWW-Authenticate challenge for the MCP endpoint (RFC 9728). The
// resource_metadata pointer is how an OAuth-capable client finds the sign-in
// server, so it can start Connect on its own. When no base URL can be worked
// out at all, the pointer is simply omitted rather than failing the 401.
export function mcpWwwAuthenticate(req: Request): string {
  const base = baseUrl(req);
  return base
    ? `Bearer realm="pixl-mcp", resource_metadata="${base}/.well-known/oauth-protected-resource"`
    : `Bearer realm="pixl-mcp"`;
}

// RFC 9728 protected-resource metadata, served at both
// /.well-known/oauth-protected-resource and the path-inserted
// /.well-known/oauth-protected-resource/api/mcp.
export function protectedResourceResponse(req: Request): Response {
  const base = baseUrl(req);
  if (!base) return Response.json({ error: "server_error" }, { status: 500, headers: noStore });
  return Response.json({
    resource: `${base}/api/mcp`,
    authorization_servers: [base],
    bearer_methods_supported: ["header"],
    resource_name: "Pixl staff MCP",
  });
}

export const noStore = { "cache-control": "no-store", pragma: "no-cache" } as const;

export function oauthError(error: string, description: string, status = 400): Response {
  return Response.json({ error, error_description: description }, { status, headers: noStore });
}
