import type { PixlMcpConfig } from "./config.js";

// The only five endpoints this process may ever call. Enforced here, not just
// by which tools happen to exist, so a future bug or a tampered tool list
// cannot reach /api/admin/kick, /api/admin/revoke-sessions or anything else.
export const ALLOWED_PATHS = new Set([
  "/api/admin/mcp/stats",
  "/api/admin/mcp/queue",
  "/api/admin/mcp/projects",
  "/api/admin/mcp/project",
  "/api/admin/mcp/player",
]);

const MAX_RESPONSE_BYTES = 512 * 1024;
const USER_AGENT = "pixl-mcp/1.0.0";

export class PixlApiError extends Error {
  readonly status: number | null;
  readonly code: string;

  constructor(status: number | null, code: string) {
    super(`Pixl API error (${status ?? "network"}): ${code}`);
    this.name = "PixlApiError";
    this.status = status;
    this.code = code;
  }
}

// Reads the body with a hard byte cap instead of trusting Content-Length: a
// chunked response without that header must not be able to balloon memory.
async function readCapped(response: Response, max: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    throw new PixlApiError(response.status, "response_too_large");
  }
  if (!response.body) {
    const body = await response.text();
    if (new TextEncoder().encode(body).byteLength > max) {
      throw new PixlApiError(response.status, "response_too_large");
    }
    return body;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        throw new PixlApiError(response.status, "response_too_large");
      }
      body += decoder.decode(value, { stream: true });
    }
    return body + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export interface PixlClient {
  get<T>(path: string, params?: Record<string, string | number | undefined>): Promise<T>;
}

function errorCode(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error.slice(0, 64) : "request_failed";
  } catch {
    return "request_failed";
  }
}

export function createPixlClient(config: PixlMcpConfig): PixlClient {
  return {
    async get<T>(
      path: string,
      params: Record<string, string | number | undefined> = {},
    ): Promise<T> {
      if (!ALLOWED_PATHS.has(path)) {
        // Programming error, not user input. Never print the key.
        throw new Error(`MCP client refused a non-MCP path: ${path}`);
      }

      const url = new URL(path, config.apiUrl);
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }

      let response: Response;
      try {
        response = await fetch(url, {
          method: "GET",
          headers: {
            accept: "application/json",
            "x-pixl-service-key": config.serviceKey,
            "user-agent": USER_AGENT,
          },
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(config.timeoutMs),
        });
      } catch {
        // No URL/query echo: search terms and Slack ids stay out of logs.
        throw new PixlApiError(null, "unreachable");
      }

      const body = await readCapped(response, MAX_RESPONSE_BYTES);
      if (!response.ok) throw new PixlApiError(response.status, errorCode(body));

      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        throw new PixlApiError(response.status, "invalid_response");
      }
      if (
        typeof payload !== "object" ||
        payload === null ||
        (payload as { ok?: unknown }).ok !== true
      ) {
        throw new PixlApiError(response.status, "invalid_response");
      }
      return payload as T;
    },
  };
}
