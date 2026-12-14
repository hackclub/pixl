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

let warnedMissingBaseUrl = false;

export function baseUrl(req?: Request | null): string | null {
  const configured = configuredBaseUrl();
  if (configured) return configured;
  if (!warnedMissingBaseUrl && process.env.NODE_ENV === "production") {
    // Discovery falling back to the request origin can silently point
    // clients at an internal host behind an ingress that rewrites Host.
    // BASE_URL is the intended production configuration: make its absence
    // loud (once per process), not a silent Connect failure.
    warnedMissingBaseUrl = true;
    console.warn("[oauth] BASE_URL is not set in production; falling back to the request origin for discovery");
  }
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
    ? `Bearer realm="pixl-mcp", resource_metadata="${base}/.well-known/oauth-protected-resource", scope="mcp"`
    : `Bearer realm="pixl-mcp", scope="mcp"`;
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
    scopes_supported: ["mcp"],
  });
}

// Authorization-server metadata (RFC 8414), served at both
// /.well-known/oauth-authorization-server and /.well-known/openid-configuration
// (some MCP clients try OIDC discovery first). Only what this server
// supports: authorization code with PKCE S256, dynamic registration, public
// clients, no refresh tokens, token revocation (RFC 7009).
export function authorizationServerResponse(req: Request): Response {
  const base = baseUrl(req);
  if (!base) return Response.json({ error: "server_error" }, { status: 500, headers: noStore });
  return Response.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["mcp"],
  });
}

export const noStore = { "cache-control": "no-store", pragma: "no-cache" } as const;

export function oauthError(error: string, description: string, status = 400): Response {
  return Response.json({ error, error_description: description }, { status, headers: noStore });
}
