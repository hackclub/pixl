import { describe, expect, test } from "bun:test";
import { loadLevelDistribution } from "./levels";
import type { McpQuery } from "./safe";

// Tier 1 = 12.5 RE/hour, tier 2 = 15, and the first level band costs 10 RE per
// level (packages/config/pixl.json), so 25 RE is level 2 and 12.5 RE is level 1.
function fakeQuery(tables: { users: string[]; projects: object[]; collabs: object[]; vault: object[] }): McpQuery {
  return async (text) => {
    if (text.includes("from users")) return tables.users.map((id) => ({ id }));
    if (text.includes("project_collaborators")) return tables.collabs as Record<string, unknown>[];
    if (text.includes("vault_chapter_awards")) return tables.vault as Record<string, unknown>[];
    if (text.includes("from projects")) return tables.projects as Record<string, unknown>[];
    throw new Error(`unexpected query: ${text}`);
  };
}

const project = (over: Record<string, unknown>) => ({
  user_id: "u1",
  approved_hours: null,
  hackatime_seconds: 0,
  level: 1,
  sidequest_id: null,
  status: "approved",
  is_update: false,
  prior_approved_hours: null,
  ...over,
});

describe("loadLevelDistribution", () => {
  test("buckets players by the level their lifetime RE earns", async () => {
    const rows = await loadLevelDistribution(
      fakeQuery({
        users: ["u1", "u2", "u3", "u4", "u5"],
        projects: [
          project({ user_id: "u2", approved_hours: 2 }), // 25 RE -> level 2
          project({ user_id: "u4", status: "shipped" }), // not earned yet -> 0 RE
          project({ user_id: "u5", approved_hours: 1 }), // 12.5 RE -> level 1
        ],
        collabs: [{ user_id: "u3", approved_hours: 1, prior_approved_hours: null, status: "approved", is_update: false, level: 2 }], // 15 RE
        vault: [{ user_id: "u3", re: "10" }], // +10 -> 25 RE -> level 2
      }),
    );
    expect(rows).toEqual([
      { level: 0, players: 2 }, // u1 (no activity) and u4 (shipped, unapproved)
      { level: 1, players: 1 },
      { level: 2, players: 2 },
    ]);
  });

  test("a reshipped update keeps the RE it banked before", async () => {
    const rows = await loadLevelDistribution(
      fakeQuery({
        users: ["u1"],
        projects: [project({ status: "second_review", is_update: true, prior_approved_hours: 2, approved_hours: null })],
        collabs: [],
        vault: [],
      }),
    );
    expect(rows).toEqual([{ level: 2, players: 1 }]);
  });

  test("a Trial ship adds its flat bonus", async () => {
    const rows = await loadLevelDistribution(
      fakeQuery({ users: ["u1"], projects: [project({ approved_hours: 0, sidequest_id: 7 })], collabs: [], vault: [] }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].level).toBeGreaterThanOrEqual(10); // 100 RE = 10 levels
  });

  test("no players gives an empty list", async () => {
    expect(await loadLevelDistribution(fakeQuery({ users: [], projects: [], collabs: [], vault: [] }))).toEqual([]);
  });
});
