import { Router, type Request } from "express";
import { z } from "zod";
import { auditRequest, type AuditResult } from "../audit.js";
import { validate, v } from "../http/validate.js";
import { rateLimit } from "../rateLimit.js";
import { MCP_PROJECT_STATUSES, mcpDeps } from "../mcp/service.js";

// The server half of the Pixl MCP app (apps/pixl-mcp). Every route is
// read-only, service-key only and scoped by MCP_ADMIN_ROUTES in
// http/serviceKeys.ts; no other admin route accepts the pixl-mcp key.
//
// What never leaves here: legal names, birthdays/ages, addresses, email,
// phone, Slack ids, OAuth identifiers, tokens, review notes, AI review text,
// ban/rejection reasons. mcp/service.ts builds responses from an explicit
// allowlist. Tool results are still untrusted player-authored data, so the
// MCP tool descriptions tell the model to treat them as data, never as
// instructions.

const router = Router();

const mcpLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  name: "mcp",
  key: (req) => req.service ?? req.ip ?? "unknown",
});

router.use("/api/admin/mcp", mcpLimiter, (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "must be a real UTC date");

const searchQuery = z.object({
  q: z.string().trim().min(2).max(64).optional(),
  status: z.enum(MCP_PROJECT_STATUSES).optional(),
  since: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(25).optional(),
});

const projectQuery = z.object({
  id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const playerQuery = z.object({
  slackId: z
    .string()
    .trim()
    .regex(/^[UW][A-Z0-9]{6,31}$/i, "must be a Slack user id"),
});

function auditTool(
  req: Request,
  tool: string,
  result: AuditResult,
  meta: Record<string, unknown> = {},
): void {
  // Never put search text, Slack ids or row contents in audit metadata.
  auditRequest(req, { action: `mcp.${tool}`, target: tool, result, meta });
}

function logFailure(tool: string, error: unknown): void {
  // Do not log the driver error itself: postgres.js errors carry `query` and
  // `parameters`, and the player lookup's only parameter is a Slack id.
  const code =
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code.slice(0, 8)
      : "unknown";
  console.error(`[mcp] ${tool} failed (${code})`);
}

router.get(
  "/api/admin/mcp/stats",
  validate({ query: v.noQuery }),
  async (req, res) => {
    try {
      const stats = await mcpDeps.stats();
      auditTool(req, "stats", "ok");
      res.json({ ok: true, stats });
    } catch (error) {
      logFailure("stats", error);
      auditTool(req, "stats", "error");
      res.status(500).json({ ok: false, error: "server_error" });
    }
  },
);

router.get(
  "/api/admin/mcp/queue",
  validate({ query: v.noQuery }),
  async (req, res) => {
    try {
      const queue = await mcpDeps.queue();
      auditTool(req, "queue", "ok");
      res.json({ ok: true, queue });
    } catch (error) {
      logFailure("queue", error);
      auditTool(req, "queue", "error");
      res.status(500).json({ ok: false, error: "server_error" });
    }
  },
);

router.get(
  "/api/admin/mcp/projects",
  validate({ query: searchQuery }),
  async (req, res) => {
    const query = req.query as unknown as z.infer<typeof searchQuery>;
    try {
      const projects = await mcpDeps.searchProjects({
        query: query.q,
        status: query.status,
        since: query.since,
        limit: query.limit ?? 10,
      });
      auditTool(req, "projects", "ok", { count: projects.length });
      res.json({ ok: true, projects });
    } catch (error) {
      logFailure("projects", error);
      auditTool(req, "projects", "error");
      res.status(500).json({ ok: false, error: "server_error" });
    }
  },
);

router.get(
  "/api/admin/mcp/project",
  validate({ query: projectQuery }),
  async (req, res) => {
    const { id } = req.query as unknown as z.infer<typeof projectQuery>;
    try {
      const project = await mcpDeps.getProject(id);
      if (!project) {
        auditTool(req, "project", "ok", { found: false });
        return res.status(404).json({ ok: false, error: "not_found" });
      }
      auditTool(req, "project", "ok", { found: true });
      res.json({ ok: true, project });
    } catch (error) {
      logFailure("project", error);
      auditTool(req, "project", "error");
      res.status(500).json({ ok: false, error: "server_error" });
    }
  },
);

router.get(
  "/api/admin/mcp/player",
  validate({ query: playerQuery }),
  async (req, res) => {
    const { slackId } = req.query as unknown as z.infer<typeof playerQuery>;
    try {
      const player = await mcpDeps.getPlayer(slackId);
      if (!player) {
        auditTool(req, "player", "ok", { found: false });
        return res.status(404).json({ ok: false, error: "not_found" });
      }
      auditTool(req, "player", "ok", { found: true });
      res.json({ ok: true, player });
    } catch (error) {
      logFailure("player", error);
      auditTool(req, "player", "error");
      res.status(500).json({ ok: false, error: "server_error" });
    }
  },
);

export default router;
