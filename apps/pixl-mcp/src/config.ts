export const DEFAULT_API_URL = "https://server.pixl.hackclub.com";
export const DEFAULT_TIMEOUT_MS = 10_000;
// Must match MIN_SERVICE_KEY_LENGTH in apps/server/src/http/serviceKeys.ts.
// Duplicated (not imported) so this app never pulls server code or an ORM in.
export const MIN_SERVICE_KEY_LENGTH = 32;

export interface PixlMcpConfig {
  apiUrl: string;
  serviceKey: string;
  timeoutMs: number;
}

function loopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function parseTimeout(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 100 || value > 60_000) {
    throw new Error("PIXL_MCP_TIMEOUT_MS must be an integer between 100 and 60000");
  }
  return value;
}

/**
 * Reads and validates the app's own configuration. The DB/server secrets are
 * not needed and are deliberately never read here.
 */
export function readConfig(env: Record<string, string | undefined> = process.env): PixlMcpConfig {
  const serviceKey = (env.PIXL_MCP_SERVICE_KEY ?? "").trim();
  if (serviceKey.length < MIN_SERVICE_KEY_LENGTH) {
    throw new Error(
      `PIXL_MCP_SERVICE_KEY must be set to at least ${MIN_SERVICE_KEY_LENGTH} characters ` +
        "(the server's SERVICE_KEY_PIXL_MCP value)",
    );
  }

  const rawUrl = (env.PIXL_API_URL ?? "").trim() || DEFAULT_API_URL;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("PIXL_API_URL must be a valid URL");
  }
  if (url.username || url.password) throw new Error("PIXL_API_URL must not contain credentials");
  if (url.search || url.hash) throw new Error("PIXL_API_URL must not contain a query or fragment");
  if (url.pathname !== "/") throw new Error("PIXL_API_URL must be an origin with no path");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopbackHost(url.hostname))) {
    throw new Error("PIXL_API_URL must use https (http is allowed only on localhost)");
  }

  return {
    apiUrl: url.origin,
    serviceKey,
    timeoutMs: parseTimeout(env.PIXL_MCP_TIMEOUT_MS),
  };
}
