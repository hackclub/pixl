import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { resetAuditThrottle, setAuditWriter, type AuditRow } from "../audit.js";
import { authGate, auditApiRequests } from "../http/gate.js";
import { adminServiceGate } from "../http/serviceKeys.js";
import { mcpDeps } from "../mcp/service.js";
import mcpRouter from "./mcp.js";

const audits: AuditRow[] = [];
setAuditWriter(async (row) => void audits.push(row));

const INTERNAL_KEY = "b".repeat(48);
const DASH_KEY = "c".repeat(48);
const MCP_KEY = "d".repeat(48);
const keys = {
  SERVICE_KEY_PIXL_DASHBOARD: DASH_KEY,
  SERVICE_KEY_INTERNAL_DASHBOARD: INTERNAL_KEY,
  SERVICE_KEY_PIXL_MCP: MCP_KEY,
};

const originalDeps = { ...mcpDeps };
let server: Server;
let base = "";

const stats = {
  generated_at: "2026-12-10T00:00:00.000Z",
  users: { total: 10, joined_7d: 1, joined_30d: 2 },
  projects: { active_total: 5, by_status: { approved: 3 }, shipped_7d: 1 },
  reviews: { approvals_7d: 2, needs_changes_7d: 0, approved_hours_total: 9 },
};

beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  app.use(auditApiRequests());
  app.use("/api/admin", adminServiceGate(keys));
  app.use(
    authGate({
      revokedAt: async () => ({ ok: true, revokedAtMs: null }),
      banState: async () => "clear",
    }),
  );
  app.use(mcpRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  Object.assign(mcpDeps, originalDeps);
  setAuditWriter(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  audits.length = 0;
  resetAuditThrottle();
  Object.assign(mcpDeps, originalDeps);
});

const get = (path: string, key = MCP_KEY) =>
  fetch(`${base}${path}`, { headers: key ? { "x-pixl-service-key": key } : {} });
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("authentication", () => {
  test("requires the MCP service key", async () => {
    expect((await get("/api/admin/mcp/stats", "")).status).toBe(401);
    expect((await get("/api/admin/mcp/stats", "wrong")).status).toBe(401);
  });

  test("the player dashboard's key is not an admin credential", async () => {
    expect((await get("/api/admin/mcp/stats", "c".repeat(48))).status).toBe(403);  });

  test("a successful call is audited as a service and as a tool", async () => {
    mcpDeps.stats = async () => stats;
    const response = await get("/api/admin/mcp/stats");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await flush();
    expect(
      audits.some(
        (row) =>
          row.action === "mcp.stats" &&
          row.actor_type === "service" &&
          row.actor_id === "pixl-mcp" &&
          row.result === "ok" &&
          row.target === "stats",
      ),
    ).toBe(true);
    expect(
      audits.some(
        (row) =>
          row.action === "http.get" &&
          row.actor_id === "pixl-mcp" &&
          row.target === "/api/admin/mcp/stats",
      ),
    ).toBe(true);
  });
});

describe("tools", () => {
  test("stats returns only aggregates", async () => {
    mcpDeps.stats = async () => stats;
    const body = (await (await get("/api/admin/mcp/stats")).json()) as Record<string, unknown>;
    expect(body).toEqual({ ok: true, stats });
  });

  test("queue returns the cached aggregate stats", async () => {
    const queue = { generated_at: "2026-12-10T00:00:00.000Z", queue: {}, activity: {} };
    mcpDeps.queue = async () => queue as never;
    const body = (await (await get("/api/admin/mcp/queue")).json()) as Record<string, unknown>;
    expect(body).toEqual({ ok: true, queue });
  });

  test("projects validates the query and passes bounded filters", async () => {
    const seen: unknown[] = [];
    mcpDeps.searchProjects = async (input) => {
      seen.push(input);
      return [
        {
          id: 7,
          name: "Game",
          status: "approved",
          project_type: "web",
          repo_url: null,
          demo_url: null,
          image_url: null,
          hackatime_seconds: 3600,
          approved_hours: 5,
          shipped_at: null,
          created_at: null,
          author: "maker",
        },
      ];
    };

    const ok = await get("/api/admin/mcp/projects?q=game&status=approved&since=2026-01-01&limit=5");
    expect(ok.status).toBe(200);
    expect(seen).toEqual([
      { query: "game", status: "approved", since: "2026-01-01", limit: 5 },
    ]);

    expect((await get("/api/admin/mcp/projects?limit=100")).status).toBe(400);
    expect((await get("/api/admin/mcp/projects?q=a")).status).toBe(400);
    expect((await get("/api/admin/mcp/projects?since=2026-02-31")).status).toBe(400);
    expect((await get("/api/admin/mcp/projects?status=deleted")).status).toBe(400);
  });

  test("project validates its id and reports missing rows as 404", async () => {
    mcpDeps.getProject = async () => null;
    expect((await get("/api/admin/mcp/project?id=0")).status).toBe(400);
    expect((await get("/api/admin/mcp/project?id=abc")).status).toBe(400);
    expect((await get("/api/admin/mcp/project?id=999")).status).toBe(404);
  });

  test("player validates the Slack id and never echoes it", async () => {
    const seen: string[] = [];
    mcpDeps.getPlayer = async (slackId) => {
      seen.push(slackId);
      return {
        display_name: "maker",
        joined_at: null,
        projects: { total: 1, approved: 1 },
        approved_hours: 3,
        last_shipped_at: null,
      };
    };

    const response = await get("/api/admin/mcp/player?slackId=U01234567AB");
    expect(response.status).toBe(200);
    expect(seen).toEqual(["U01234567AB"]);
    const text = await response.text();
    expect(text).not.toContain("U01234567AB");
    expect(text).toContain("maker");

    expect((await get("/api/admin/mcp/player?slackId=not-a-slack-id")).status).toBe(400);
    expect((await get("/api/admin/mcp/player?slackId=U01234567AB%27%20OR%201=1")).status).toBe(400);

    await flush();
    const playerAudit = audits.find((row) => row.action === "mcp.player");
    expect(playerAudit?.result).toBe("ok");
    expect(JSON.stringify(playerAudit?.meta)).not.toContain("U01234567AB");
  });

  test("database failures are generic and audited", async () => {
    mcpDeps.stats = async () => {
      throw new Error("relation secret_table does not exist");
    };
    const response = await get("/api/admin/mcp/stats");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "server_error" });
    await flush();
    expect(audits.some((row) => row.action === "mcp.stats" && row.result === "error")).toBe(true);
  });
});

describe("admin isolation", () => {
  test("the MCP key cannot reach a route outside its allowlist", async () => {
    // This server also gets an unrelated admin route to prove the gate, not
    // the absence of a handler, is what refuses the MCP key.
    const app = express();
    app.use("/api/admin", adminServiceGate(keys));
    app.get("/api/admin/online", (_req, res) => res.json({ ok: true }));
    const other = createServer(app);
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    try {
      expect(
        (
          await fetch(`${otherBase}/api/admin/online`, {
            headers: { "x-pixl-service-key": MCP_KEY },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${otherBase}/api/admin/online`, {
            headers: { "x-pixl-service-key": INTERNAL_KEY },
          })
        ).status,
      ).toBe(200);
      // Even an allowlisted path is method-sensitive: MCP may only read.
      expect(
        (
          await fetch(`${otherBase}/api/admin/mcp/stats`, {
            method: "POST",
            headers: { "x-pixl-service-key": MCP_KEY },
          })
        ).status,
      ).toBe(403);
    } finally {
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });
});
