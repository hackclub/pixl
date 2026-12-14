import { audit } from "@/lib/audit";
import { clientIp, errorCode } from "@/lib/auditTarget";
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
// out Connect for everyone else. The per-IP budget is deliberately generous
// (100/hour): Claude.ai registers server-side from a small shared egress IP
// pool, so a tight per-IP cap would bind across all staff at once. A
// separate global ceiling still bounds how fast the table can grow overall.
// Like the app's other limiters these buckets are per-process (the ingress
// shield bounds floods across instances), and the IP key relies on the same
// single trusted ingress hop as audit logging (lib/auditTarget.ts); with no
// IP at all only the global ceiling applies.
const perIpRegistrationLimiter = createKeyLimiter(100, 60 * 60_000);
const globalRegistrationLimiter = createKeyLimiter(300, 60 * 60_000);

export async function POST(req: Request): Promise<Response> {
  const ip = clientIp((n) => req.headers.get(n));
  if ((ip && !perIpRegistrationLimiter(ip)) || !globalRegistrationLimiter("all")) {
    // Fixed hourly window: tell the client when it actually resets.
    const retryAfter = String(Math.ceil((60 * 60_000 - (Date.now() % (60 * 60_000))) / 1000));
    return Response.json(
      { error: "rate_limited", error_description: "Too many registrations. Try again later." },
      { status: 429, headers: { ...noStore, "retry-after": retryAfter } },
    );
  }

  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > 16_384) return oauthError("invalid_client_metadata", "Request body too large.", 413);
    body = JSON.parse(text);
  } catch {
    return oauthError("invalid_client_metadata", "Body must be JSON.");
  }
  const b = (body ?? {}) as Record<string, unknown>;

  // client_name is optional in RFC 7591; generic clients may omit it.
  const name = cleanClientName(b.client_name) ?? "Pixl MCP client";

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
  try {
    await registerClient(clientId, name, uniqueUris);
  } catch (e) {
    console.error("[oauth] client registration failed", errorCode(e));
    return oauthError("server_error", "Could not register the client. Try again later.", 503);
  }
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
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uniqueUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    },
    { status: 201, headers: noStore },
  );
}
