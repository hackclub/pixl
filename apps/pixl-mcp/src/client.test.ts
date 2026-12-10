import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ALLOWED_PATHS, createPixlClient, PixlApiError } from "./client.js";
import { MIN_SERVICE_KEY_LENGTH } from "./config.js";

const KEY = "s".repeat(MIN_SERVICE_KEY_LENGTH);
let server: Server;
let base = "";
let hits = 0;
let lastKey = "";
let mode: "ok" | "error" | "redirect" | "large" | "large-chunked" | "bad-json" | "not-ok" = "ok";

beforeAll(async () => {
  server = createServer((req, res) => {
    hits++;
    lastKey = String(req.headers["x-pixl-service-key"] ?? "");
    if (mode === "redirect") {
      res.writeHead(302, { location: "/api/admin/mcp/stats" });
      return res.end();
    }
    if (mode === "large") {
      res.writeHead(200, { "content-type": "application/json", "content-length": String(1024 * 1024) });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (mode === "large-chunked") {
      // No Content-Length: the cap must still apply while streaming.
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"ok":true,"padding":"');
      return res.end("x".repeat(600 * 1024));
    }
    if (mode === "error") {
      res.writeHead(403, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "forbidden" }));
    }
    if (mode === "bad-json") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end("not json");
    }
    if (mode === "not-ok") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: false }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function client(timeoutMs = 2000) {
  return createPixlClient({ apiUrl: base, serviceKey: KEY, timeoutMs });
}

describe("Pixl client", () => {
  test("only the five MCP paths are allowed", () => {
    expect([...ALLOWED_PATHS].sort()).toEqual([
      "/api/admin/mcp/player",
      "/api/admin/mcp/project",
      "/api/admin/mcp/projects",
      "/api/admin/mcp/queue",
      "/api/admin/mcp/stats",
    ]);
  });

  test("refuses any other admin path before making a request", async () => {
    hits = 0;
    await expect(client().get("/api/admin/kick")).rejects.toThrow("non-MCP path");
    expect(hits).toBe(0);
  });

  test("sends the service key and returns the JSON body", async () => {
    mode = "ok";
    hits = 0;
    const body = await client().get<{ ok: true; path: string }>("/api/admin/mcp/projects", {
      q: "game",
      limit: 5,
      missing: undefined,
    });
    expect(hits).toBe(1);
    expect(lastKey).toBe(KEY);
    expect(body.ok).toBe(true);
  });

  test("maps HTTP failures to a typed error without leaking the key", async () => {
    mode = "error";
    try {
      await client().get("/api/admin/mcp/stats");
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(PixlApiError);
      const apiError = error as PixlApiError;
      expect(apiError.status).toBe(403);
      expect(apiError.code).toBe("forbidden");
      expect(apiError.message).not.toContain(KEY);
    }
  });

  test("refuses redirects instead of forwarding the key", async () => {
    mode = "redirect";
    await expect(client().get("/api/admin/mcp/stats")).rejects.toThrow("unreachable");
  });

  test("caps oversized responses", async () => {
    mode = "large";
    await expect(client().get("/api/admin/mcp/stats")).rejects.toThrow("response_too_large");
    mode = "large-chunked";
    await expect(client().get("/api/admin/mcp/stats")).rejects.toThrow("response_too_large");
  });

  test("rejects invalid or unsuccessful envelopes", async () => {
    mode = "bad-json";
    await expect(client().get("/api/admin/mcp/stats")).rejects.toThrow("invalid_response");
    mode = "not-ok";
    await expect(client().get("/api/admin/mcp/stats")).rejects.toThrow("invalid_response");
  });
});
