import { sql } from "../pgCompat";

// Read-only queries behind the staff MCP endpoint (app/api/mcp, lib/mcp/tools.ts).
// Every MCP query goes through this module or reads explicit columns, never
// `select *`: every response field is built from an explicit allowlist below
// so a migration that adds a new PII column cannot silently start leaking it.
//
// Deliberately absent, forever: users.real_name / first_name / last_name /
// legal_first_name / legal_last_name / birthday / address_* / phone /
// hackatime_token / oauth_id / slack_id, and project review notes, AI review
// text, bans, rejections, holds and Airtable ids. A player is identified here
// only by the in-game display name they chose themselves, and only when the
// caller already knows their Slack id. See lib/mcp/README.md.

export type McpQuery = (
  text: string,
  params?: readonly unknown[],
) => Promise<Record<string, unknown>[]>;

export const liveQuery: McpQuery = async (text, params = []) => {
  const rows = await sql.unsafe(text, params as never[]);
  return rows as unknown as Record<string, unknown>[];
};

// Project statuses a caller may filter by. Review-internal states are
// included because staff legitimately ask "what is waiting on us", but they
// still only ever produce the safe project fields below.
export const MCP_PROJECT_STATUSES = [
  "draft",
  "shipped",
  "needs_changes",
  "approved",
  "fraud_review",
  "second_review",
] as const;

export type McpProjectStatus = (typeof MCP_PROJECT_STATUSES)[number];

export interface McpStats {
  generated_at: string;
  users: { total: number; joined_7d: number; joined_30d: number };
  projects: {
    active_total: number;
    by_status: Record<string, number>;
    shipped_7d: number;
  };
  reviews: {
    approvals_7d: number;
    needs_changes_7d: number;
    approved_hours_total: number;
  };
}

export interface SafeProject {
  id: number;
  name: string;
  status: string;
  project_type: string;
  description?: string;
  repo_url: string | null;
  demo_url: string | null;
  image_url: string | null;
  hackatime_seconds: number;
  approved_hours: number | null;
  shipped_at: string | null;
  created_at: string | null;
  author: string;
}

export interface SafePlayer {
  display_name: string;
  joined_at: string | null;
  projects: { total: number; approved: number };
  approved_hours: number;
  last_shipped_at: string | null;
}

export interface SearchProjectsInput {
  query?: string;
  status?: McpProjectStatus;
  /** Inclusive lower bound on shipped_at, as YYYY-MM-DD (UTC). */
  since?: string;
  limit: number;
  /** Restrict to one review queue's kind (a scoped reviewer). */
  kind?: "software" | "hardware" | null;
  /** Include fraud_review / second_review projects. Default true; staff without the fraud role pass false. */
  laterStages?: boolean;
  /** Restrict to ONLY the later stages (fraud-only reviewers see nothing else). Default false. */
  onlyLaterStages?: boolean;
}

export interface ProjectScope {
  kind?: "software" | "hardware" | null;
  laterStages?: boolean;
  onlyLaterStages?: boolean;
}

// Strip C0/C1 control characters (including ANSI escapes) so player-authored
// text cannot rewrite a terminal or the MCP client's UI, then cap length.
// Text is still untrusted data: tool descriptions tell the model never to
// treat it as instructions.
export function safeText(raw: unknown, max: number): string {
  return String(raw ?? "")
    // OSC and CSI control sequences, including ANSI colours.
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    // Bidi overrides/isolates and directional marks can visually reorder
    // player-authored text; zero-width characters and the BOM can hide or
    // spoof boundaries in displayed names.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "")
    // Remaining C0/C1 control characters.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .trim()
    .slice(0, max);
}

/** Escapes a caller-supplied substring for use inside a LIKE/ILIKE pattern (Postgres' default escape character is the backslash). */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function finiteNumber(raw: unknown, fallback = 0): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function isoOrNull(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const date = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function safeHttpUrl(raw: unknown): string | null {
  const text = safeText(raw, 2048);
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

// approved_hours is a review proposal until the project is actually approved;
// same rule the player-facing serializer enforces (routes/projects.ts).
function approvedHours(status: string, raw: unknown): number | null {
  if (status !== "approved") return null;
  return raw === null || raw === undefined ? null : finiteNumber(raw);
}

export function toSafeProject(
  row: Record<string, unknown>,
  opts: { includeDescription?: boolean } = {},
): SafeProject {
  const status = safeText(row.status, 32);
  const project: SafeProject = {
    id: finiteNumber(row.id),
    name: safeText(row.name, 200),
    status,
    project_type: safeText(row.project_type ?? row.type, 32),
    repo_url: safeHttpUrl(row.repo_url),
    demo_url: safeHttpUrl(row.demo_url),
    image_url: safeHttpUrl(row.image_url),
    hackatime_seconds: Math.max(0, finiteNumber(row.hackatime_seconds)),
    approved_hours: approvedHours(status, row.approved_hours),
    shipped_at: isoOrNull(row.shipped_at),
    created_at: isoOrNull(row.created_at),
    author: safeText(row.author ?? row.display_name, 80),
  };
  if (opts.includeDescription) project.description = safeText(row.description, 2000);
  return project;
}

export function toSafePlayer(row: Record<string, unknown>): SafePlayer {
  return {
    display_name: safeText(row.display_name, 80),
    joined_at: isoOrNull(row.joined_at ?? row.created_at),
    projects: {
      total: Math.max(0, finiteNumber(row.projects_total)),
      approved: Math.max(0, finiteNumber(row.projects_approved)),
    },
    approved_hours: Math.max(0, finiteNumber(row.approved_hours)),
    last_shipped_at: isoOrNull(row.last_shipped_at),
  };
}

/** Program-wide aggregate counts. No rows carry an identity. */
export async function loadStats(query: McpQuery = liveQuery): Promise<McpStats> {
  const [totals] = await query(
    `select
       (select count(*) from users)::int as users_total,
       (select count(*) from users where created_at >= now() - interval '7 days')::int as users_joined_7d,
       (select count(*) from users where created_at >= now() - interval '30 days')::int as users_joined_30d,
       (select count(*) from projects
         where archived_at is null and rejected_at is null and banned_at is null)::int as active_projects_total,
       (select count(*) from projects
         where archived_at is null and rejected_at is null and banned_at is null
           and shipped_at >= now() - interval '7 days')::int as shipped_7d,
       (select count(*) from review_audits
         where verdict = 'approved' and created_at >= now() - interval '7 days')::int as approvals_7d,
       (select count(*) from review_audits
         where verdict = 'needs_changes' and created_at >= now() - interval '7 days')::int as needs_changes_7d,
       (select coalesce(sum(approved_hours), 0) from projects
         where status = 'approved') as approved_hours_total`,
  );

  const statusRows = await query(
    `select status, count(*)::int as count
       from projects
      where archived_at is null and rejected_at is null and banned_at is null
      group by status
      order by status`,
  );

  const byStatus: Record<string, number> = {};
  for (const row of statusRows) {
    const status = safeText(row.status, 32);
    if (status) byStatus[status] = Math.max(0, finiteNumber(row.count));
  }

  return {
    generated_at: new Date().toISOString(),
    users: {
      total: Math.max(0, finiteNumber(totals?.users_total)),
      joined_7d: Math.max(0, finiteNumber(totals?.users_joined_7d)),
      joined_30d: Math.max(0, finiteNumber(totals?.users_joined_30d)),
    },
    projects: {
      active_total: Math.max(0, finiteNumber(totals?.active_projects_total)),
      by_status: byStatus,
      shipped_7d: Math.max(0, finiteNumber(totals?.shipped_7d)),
    },
    reviews: {
      approvals_7d: Math.max(0, finiteNumber(totals?.approvals_7d)),
      needs_changes_7d: Math.max(0, finiteNumber(totals?.needs_changes_7d)),
      approved_hours_total: Math.max(0, finiteNumber(totals?.approved_hours_total)),
    },
  };
}

/** Project search by exact substring of the title, optional status/ship date. */
export async function searchProjects(
  input: SearchProjectsInput,
  query: McpQuery = liveQuery,
): Promise<SafeProject[]> {
  const rows = await query(
    `select p.id, p.name, p.status, p.project_type, p.hackatime_seconds,
            p.approved_hours, p.shipped_at, p.created_at, u.display_name as author
       from projects p
       join users u on u.id = p.user_id
      where p.archived_at is null
        and p.rejected_at is null
        and p.banned_at is null
        and ($1::text is null or strpos(lower(p.name), lower($1)) > 0)
        and ($2::text is null or p.status = $2)
        and ($3::timestamptz is null or p.shipped_at >= $3)
        and ($5::text is null or p.kind = $5)
        and ($6::boolean or p.status not in ('fraud_review', 'second_review'))
        and ($7::boolean = false or p.status in ('fraud_review', 'second_review'))
      order by coalesce(p.shipped_at, p.created_at) desc
      limit $4`,
    [
      input.query?.trim().slice(0, 64) || null,
      input.status ?? null,
      input.since ? `${input.since}T00:00:00.000Z` : null,
      // Enforced here too, not only in the route schema: this module is the
      // last line before SQL and a future caller must not be able to ask for
      // an unbounded page.
      Math.min(25, Math.max(1, Math.trunc(input.limit || 10))),
      input.kind ?? null,
      input.laterStages ?? true,
      input.onlyLaterStages ?? false,
    ],
  );
  return rows.map((row) => toSafeProject(row));
}

/** One project by id, only while it is still live (not archived/rejected/banned). */
export async function getProject(
  id: number,
  query: McpQuery = liveQuery,
  scope: ProjectScope = {},
): Promise<SafeProject | null> {
  const rows = await query(
    `select p.id, p.name, p.status, p.project_type, p.description, p.repo_url,
            p.demo_url, p.image_url, p.hackatime_seconds, p.approved_hours,
            p.shipped_at, p.created_at, u.display_name as author
       from projects p
       join users u on u.id = p.user_id
      where p.id = $1
        and p.archived_at is null
        and p.rejected_at is null
        and p.banned_at is null
        and ($2::text is null or p.kind = $2)
        and ($3::boolean or p.status not in ('fraud_review', 'second_review'))
        and ($4::boolean = false or p.status in ('fraud_review', 'second_review'))
      limit 1`,
    [id, scope.kind ?? null, scope.laterStages ?? true, scope.onlyLaterStages ?? false],
  );
  const row = rows[0];
  return row ? toSafeProject(row, { includeDescription: true }) : null;
}

/**
 * A player by exact Slack id, reduced to non-PII program facts. There is
 * intentionally no search-by-display-name query: that would turn this into a
 * player directory and invite enumeration.
 */
export async function getPlayer(
  slackId: string,
  query: McpQuery = liveQuery,
): Promise<SafePlayer | null> {
  const rows = await query(
    `select u.display_name, u.created_at as joined_at,
            (select count(*) from projects p
              where p.user_id = u.id
                and p.archived_at is null and p.rejected_at is null and p.banned_at is null)::int as projects_total,
            (select count(*) from projects p
              where p.user_id = u.id
                and p.archived_at is null and p.rejected_at is null and p.banned_at is null
                and p.status = 'approved')::int as projects_approved,
            (select coalesce(sum(p.approved_hours), 0) from projects p
              where p.user_id = u.id and p.status = 'approved') as approved_hours,
            (select max(p.shipped_at) from projects p where p.user_id = u.id) as last_shipped_at
       from users u
      where u.slack_id = $1
      limit 1`,
    [slackId],
  );
  const row = rows[0];
  return row ? toSafePlayer(row) : null;
}
