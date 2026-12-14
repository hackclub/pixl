import { audit } from "@/lib/audit";
import { clientIp } from "@/lib/auditTarget";
import { createKeyLimiter } from "@/lib/mcp/auth";
import { cleanClientName, isTrustedClientRedirect, MAX_REDIRECT_URIS, newClientId, validateRedirectUri } from "@/lib/mcp/oauth";
import { oauthError, noStore } from "@/lib/mcp/oauthRoutes";
import { registerClient } from "@/lib/mcp/oauthStore";

// RFC 7591 dynamic client registration for public clients. Anyone may register
// a client, but a client has no power on its own: the person still signs in
// and approves it on /oauth/authorize, and only then gets a token.
export const dynamic = "force-dynamic";

// Registrations are cheap to spam and the table only grows, so they are
// rate-limited per client IP: one caller exhausting its budget must not lock
// out Connect for everyone else. A separate, much higher global ceiling
// still bounds how fast the table can grow overall. Like the app's other
// limiters these buckets are per-process (the ingress shield bounds floods
// across instances), and the IP key relies on the same single trusted
// ingress hop as audit logging (lib/auditTarget.ts).
const perIpRegistrationLimiter = createKeyLimiter(10, 60 * 60_000);
const globalRegistrationLimiter = createKeyLimiter(300, 60 * 60_000);

export async function POST(req: Request): Promise<Response> {
  const ip = clientIp((n) => req.headers.get(n)) ?? "unknown";
  if (!perIpRegistrationLimiter(ip) || !globalRegistrationLimiter("all")) {
    return Response.json(
      { error: "rate_limited", error_description: "Too many registrations. Try again later." },
      { status: 429, headers: { ...noStore, "retry-after": "60" } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return oauthError("invalid_client_metadata", "Body must be JSON.");
  }
  const b = (body ?? {}) as Record<string, unknown>;

  const name = cleanClientName(b.client_name);
  if (!name) return oauthError("invalid_client_metadata", "client_name is required.");

  if (!Array.isArray(b.redirect_uris) || b.redirect_uris.length === 0 || b.redirect_uris.length > MAX_REDIRECT_URIS) {
    return oauthError("invalid_redirect_uri", `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} URIs.`);
  }
  const uris: string[] = [];
  for (const raw of b.redirect_uris) {
    const ok = validateRedirectUri(raw);
    if (!ok) return oauthError("invalid_redirect_uri", "Redirect URIs must be https, or http on localhost.");
    if (!isTrustedClientRedirect(ok)) {
      return oauthError("invalid_redirect_uri", "Only Claude and local apps can register with Pixl.");
    }
    uris.push(ok);
  }

  const uniqueUris = [...new Set(uris)];
  const clientId = newClientId();
  await registerClient(clientId, name, uniqueUris);
  await audit(
    {
      action: "mcp.oauth_register",
      result: "ok",
      target: `client:${clientId}`,
      meta: { redirect_hosts: [...new Set(uniqueUris.map((u) => new URL(u).host))] },
    },
    req,
  );
  return Response.json(
    {
      client_id: clientId,
      client_name: name,
      redirect_uris: uniqueUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    },
    { status: 201, headers: noStore },
  );
}
