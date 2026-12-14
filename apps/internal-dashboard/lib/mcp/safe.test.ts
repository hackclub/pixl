import { describe, expect, test } from "bun:test";
import {
  escapeLikePattern,
  getPlayer,
  getProject,
  loadStats,
  safeText,
  searchProjects,
  toSafePlayer,
  toSafeProject,
  type McpQuery,
} from "./safe";

// A row carrying every PII / review-secret column this surface must never
// return. The serializers are default-deny, so extra columns simply vanish.
const dirtyRow: Record<string, unknown> = {
  id: "42",
  name: "  My Game\u001b[31m\u202e  ",
  status: "approved",
  project_type: "web",
  description: "A neat game",
  repo_url: "https://github.com/example/game",
  demo_url: "javascript:alert(1)",
  image_url: "",
  hackatime_seconds: 3600,
  approved_hours: 12.5,
  shipped_at: "2026-01-02T03:04:05.000Z",
  created_at: "2026-01-01T00:00:00.000Z",
  author: "maker",
  // Never returned:
  user_id: "11111111-1111-1111-1111-111111111111",
  real_name: "Jane Legal Doe",
  first_name: "Jane",
  last_name: "Doe",
  legal_first_name: "Jane",
  legal_last_name: "Doe",
  birthday: "2010-05-01",
  address_line1: "1 Secret Lane",
  address_city: "Burlington",
  address_postal: "05401",
  phone: "+15555550123",
  email: "jane@example.com",
  slack_id: "U01234567AB",
  hackatime_token: "secret-token",
  oauth_id: "oauth-secret",
  review_note: "staff-only note",
  review_draft: { note: "draft" },
  ai_review_summary: "AI says something",
  ban_reason: "banned reason",
  reject_reason: "reject reason",
  hold_reason: "hold reason",
  airtable_record_id: "rec123",
};

const safeProjectKeys = [
  "approved_hours",
  "author",
  "created_at",
  "demo_url",
  "hackatime_seconds",
  "id",
  "image_url",
  "name",
  "project_type",
  "repo_url",
  "shipped_at",
  "status",
];

const safePlayerKeys = [
  "approved_hours",
  "display_name",
  "joined_at",
  "last_shipped_at",
  "projects",
];

function expectNoSecrets(value: unknown): void {
  const json = JSON.stringify(value);
  for (const secret of [
    "Jane",
    "Doe",
    "2010-05-01",
    "1 Secret Lane",
    "05401",
    "+15555550123",
    "jane@example.com",
    "U01234567AB",
    "secret-token",
    "oauth-secret",
    "staff-only note",
    "AI says something",
    "banned reason",
    "reject reason",
    "hold reason",
    "rec123",
    "11111111-1111-1111-1111-111111111111",
  ]) {
    expect(json).not.toContain(secret);
  }
}

describe("safeText and LIKE escaping", () => {
  test("strips direction marks, zero-width characters and the BOM", () => {
    expect(safeText("a\u200fb\u200ec\u2060d\ufeffe\u200b", 100)).toBe("abcde");
    expect(safeText("x\u202ey", 100)).toBe("xy");
  });

  test("escapeLikePattern escapes %, _ and backslash for literal matching", () => {
    expect(escapeLikePattern("100%_done\\")).toBe("100\\%\\_done\\\\");
    expect(escapeLikePattern("plain")).toBe("plain");
  });
});

describe("project serializer", () => {
  test("returns only allowlisted fields and no PII", () => {
    const safe = toSafeProject(dirtyRow, { includeDescription: true });
    expect(Object.keys(safe).sort()).toEqual([...safeProjectKeys, "description"].sort());
    expectNoSecrets(safe);
    expect(safe.name).toBe("My Game");
    expect(safe.demo_url).toBeNull();
    expect(safe.image_url).toBeNull();
    expect(safe.author).toBe("maker");
  });

  test("description is opt-in and capped", () => {
    const list = toSafeProject(dirtyRow);
    expect("description" in list).toBe(false);
    const detail = toSafeProject({ ...dirtyRow, description: "x".repeat(5000) }, { includeDescription: true });
    expect(detail.description!.length).toBe(2000);
  });

  test("approved hours are hidden until a project is actually approved", () => {
    expect(toSafeProject({ ...dirtyRow, status: "needs_changes" }).approved_hours).toBeNull();
    expect(toSafeProject({ ...dirtyRow, status: "shipped" }).approved_hours).toBeNull();
    expect(toSafeProject({ ...dirtyRow, status: "approved" }).approved_hours).toBe(12.5);
  });
});

describe("player serializer", () => {
  test("returns only non-PII program facts", () => {
    const safe = toSafePlayer({
      ...dirtyRow,
      display_name: "maker",
      joined_at: "2026-01-01T00:00:00.000Z",
      projects_total: 4,
      projects_approved: 2,
      last_shipped_at: "2026-02-01T00:00:00.000Z",
    });
    expect(Object.keys(safe).sort()).toEqual(safePlayerKeys);
    expectNoSecrets(safe);
    expect(safe.projects).toEqual({ total: 4, approved: 2 });
  });
});

describe("queries", () => {
  test("loadStats aggregates and never selects an identity column", async () => {
    const calls: string[] = [];
    const query: McpQuery = async (text) => {
      calls.push(text);
      if (text.includes("users_total")) {
        return [
          {
            users_total: 10,
            users_joined_7d: 2,
            users_joined_30d: 5,
            active_projects_total: 8,
            shipped_7d: 3,
            approvals_7d: 4,
            needs_changes_7d: 1,
            approved_hours_total: 42.5,
          },
        ];
      }
      return [
        { status: "approved", count: 6 },
        { status: "shipped", count: 2 },
      ];
    };

    const stats = await loadStats(query);
    expect(stats.users).toEqual({ total: 10, joined_7d: 2, joined_30d: 5 });
    expect(stats.projects.by_status).toEqual({ approved: 6, shipped: 2 });
    expect(stats.reviews.approved_hours_total).toBe(42.5);
    for (const text of calls) {
      expect(text.toLowerCase()).not.toContain("select *");
      expect(text).not.toContain("real_name");
      expect(text).not.toContain("birthday");
      expect(text).not.toContain("address_");
      expect(text).not.toContain("phone");
    }
  });

  test("searchProjects parameterizes every filter and returns safe rows", async () => {
    let captured: { text: string; params: readonly unknown[] } | null = null;
    const query: McpQuery = async (text, params = []) => {
      captured = { text, params };
      return [dirtyRow];
    };
    const rows = await searchProjects(
      { query: "game", status: "approved", since: "2026-01-01", limit: 5 },
      query,
    );

    expect(captured!.params).toEqual(["game", "approved", "2026-01-01T00:00:00.000Z", 5, null, true, false]);
    // Scope is applied in SQL, not after the fact.
    expect(captured!.text).toContain("p.kind = $5");
    expect(rows).toHaveLength(1);
    expectNoSecrets(rows);
    expect(rows[0]!.name).toBe("My Game");
  });

  test("searchProjects clamps the row limit and query length itself", async () => {
    let params: readonly unknown[] = [];
    const query: McpQuery = async (_text, p = []) => {
      params = p;
      return [];
    };

    await searchProjects({ query: "x".repeat(200), limit: 1000 }, query);
    expect((params[0] as string).length).toBe(64);
    expect(params[3]).toBe(25);

    await searchProjects({ limit: -5 }, query);
    expect(params[3]).toBe(1);
  });

  test("getProject returns null when no live row matches", async () => {
    expect(await getProject(999, async () => [])).toBeNull();
    const project = await getProject(42, async () => [dirtyRow]);
    expect(project?.id).toBe(42);
    expectNoSecrets(project);
  });

  test("getPlayer looks up by Slack id but never returns it", async () => {
    let params: readonly unknown[] = [];
    const player = await getPlayer("U01234567AB", async (_text, p = []) => {
      params = p;
      return [
        {
          display_name: "maker",
          joined_at: "2026-01-01T00:00:00.000Z",
          projects_total: 3,
          projects_approved: 1,
          approved_hours: 8,
          last_shipped_at: null,
          real_name: "Jane Legal Doe",
          birthday: "2010-05-01",
          slack_id: "U01234567AB",
        },
      ];
    });
    expect(params).toEqual(["U01234567AB"]);
    expect(player).not.toBeNull();
    expectNoSecrets(player);
    expect(Object.keys(player!).sort()).toEqual(safePlayerKeys);
  });
});
