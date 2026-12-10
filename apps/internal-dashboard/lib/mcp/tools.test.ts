import { describe, expect, test } from "bun:test";
import { resolveAccess, type AdminAccess, type RoleInputs } from "../roles";
import { TOOLS, registerMcpTools, toolsFor, type McpCallEvent } from "./tools";
import type { McpQuery } from "./safe";

function access(slackId: string, input: Partial<RoleInputs>): AdminAccess {
  return resolveAccess(
    { slackId, name: slackId, exp: 0 },
    { ownerIds: [], secondPassIds: [], adminPermissions: null, isHelper: false, isFulfiller: false, ...input },
  )!;
}

const owner = access("U0OWNER", { ownerIds: ["U0OWNER"] });
const reviewer = access("U0REVIEW", { adminPermissions: ["review"] });
const hwReviewer = access("U0HW", { adminPermissions: ["review", "review_hardware_only"] });
const fraudOnly = access("U0FRAUD", { adminPermissions: ["fraud_review"] });
const helper = access("U0HELP", { isHelper: true });
const fulfiller = access("U0FULFIL", { isFulfiller: true });

const names = (a: AdminAccess) => toolsFor(a).map((t) => t.name);

describe("tool visibility follows the role", () => {
  test("every staff role gets the common tools", () => {
    for (const a of [owner, reviewer, helper, fulfiller, fraudOnly]) {
      expect(names(a)).toEqual(expect.arrayContaining(["pixl_whoami", "pixl_stats", "pixl_search_projects", "pixl_project"]));
    }
  });

  test("a reviewer gets review tools but no owner, ticket or order tools", () => {
    const n = names(reviewer);
    expect(n).toEqual(expect.arrayContaining(["review_queue_summary", "review_queue_list", "review_project_evidence", "review_my_activity"]));
    for (const t of ["owner_audit_log", "owner_team", "owner_mcp_tokens", "orders_queue", "tickets_open", "pixl_player"]) {
      expect(n).not.toContain(t);
    }
  });

  test("a helper gets tickets and player lookup only", () => {
    const n = names(helper);
    expect(n).toEqual(expect.arrayContaining(["tickets_open", "pixl_player"]));
    for (const t of ["review_queue_list", "orders_queue", "owner_audit_log"]) expect(n).not.toContain(t);
  });

  test("a fulfiller gets the order queue only", () => {
    const n = names(fulfiller);
    expect(n).toContain("orders_queue");
    for (const t of ["tickets_open", "review_queue_list", "owner_team"]) expect(n).not.toContain(t);
  });

  test("a fraud-only reviewer gets no queue tools", () => {
    const n = names(fraudOnly);
    for (const t of ["review_queue_list", "review_queue_summary", "review_project_evidence"]) expect(n).not.toContain(t);
  });

  test("only an owner gets the owner tools", () => {
    const ownerOnly = TOOLS.filter((t) => t.requirement === "owner").map((t) => t.name);
    expect(ownerOnly.length).toBeGreaterThanOrEqual(3);
    for (const a of [reviewer, helper, fulfiller, fraudOnly]) {
      for (const t of ownerOnly) expect(names(a)).not.toContain(t);
    }
    for (const t of ownerOnly) expect(names(owner)).toContain(t);
  });
});

// A minimal stand-in for McpServer that records registrations.
function fakeServer() {
  const handlers = new Map<string, (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const server = {
    registerTool(name: string, _config: unknown, cb: (args: unknown) => Promise<never>) {
      handlers.set(name, cb);
    },
  };
  return { server: server as never, handlers };
}

describe("registerMcpTools", () => {
  test("registers exactly the tools the role allows", () => {
    const { server, handlers } = fakeServer();
    registerMcpTools(server, helper, { onCall: () => {}, query: async () => [] });
    expect([...handlers.keys()].sort()).toEqual(names(helper).sort());
  });

  test("only the explicitly marked tools write, only owners get them, and clients are told", () => {
    const registered = new Map<string, { annotations: { readOnlyHint: boolean; destructiveHint: boolean } }>();
    const server = { registerTool: (n: string, config: never) => void registered.set(n, config) };
    registerMcpTools(server as never, owner, { onCall: () => {}, query: async () => [] });
    expect(registered.size).toBe(names(owner).length);
    const writers = TOOLS.filter((t) => t.write).map((t) => t.name);
    expect(writers).toEqual(["pixels_adjust"]);
    for (const [n, c] of registered) {
      expect(c.annotations.readOnlyHint).toBe(!writers.includes(n));
      expect(c.annotations.destructiveHint).toBe(writers.includes(n));
    }
    for (const a of [reviewer, helper, fulfiller, fraudOnly]) for (const w of writers) expect(names(a)).not.toContain(w);
  });

  test("a reviewer scoped to hardware cannot search software or later-stage projects", async () => {
    const { server, handlers } = fakeServer();
    const seen: unknown[][] = [];
    registerMcpTools(server, hwReviewer, {
      onCall: () => {},
      query: async (_t, p) => (seen.push([...(p ?? [])]), []),
    });
    await handlers.get("pixl_search_projects")!({});
    expect(seen[0]!.slice(-2)).toEqual(["hardware", false]);
    await handlers.get("pixl_project")!({ id: 5 });
    expect(seen[1]!.slice(1)).toEqual(["hardware", false]);
  });

  test("pixels_adjust previews first and writes nothing until confirmed", async () => {
    const { server, handlers } = fakeServer();
    const texts: string[] = [];
    const query: McpQuery = async (text) => {
      texts.push(text);
      if (text.includes("from users")) return [{ id: "u", display_name: "Kid", pixels: 10 }];
      if (text.includes("sum(abs(amount))")) return [{ n: 0 }];
      if (text.includes("adjust_user_pixels")) return [{ balance: 0 }];
      return [];
    };
    registerMcpTools(server, owner, { onCall: () => {}, query });
    const id = "11111111-1111-1111-1111-111111111111";
    const base = { userId: id, mode: "deduct", amount: 50, reason: "fraud clawback" };
    const preview = JSON.parse((await handlers.get("pixels_adjust")!(base)).content[0]!.text);
    expect(preview).toMatchObject({ applied: false, preview: { balance_before: 10, balance_after: 0, clamped_at_zero: true } });
    expect(texts.some((t) => t.includes("adjust_user_pixels") || t.includes("insert"))).toBe(false);
    const done = JSON.parse((await handlers.get("pixels_adjust")!({ ...base, confirm: true })).content[0]!.text);
    expect(done.applied).toBe(true);
    expect(texts.some((t) => t.includes("adjust_user_pixels"))).toBe(true);
    expect(texts.some((t) => t.includes("insert into mod_actions"))).toBe(true);
  });

  test("pixels_adjust refuses past the daily cap", async () => {
    const { server, handlers } = fakeServer();
    const query: McpQuery = async (text) =>
      text.includes("from users") ? [{ id: "u", display_name: "Kid", pixels: 999 }] : text.includes("sum(abs") ? [{ n: 4900 }] : [];
    registerMcpTools(server, owner, { onCall: () => {}, query });
    const res = await handlers.get("pixels_adjust")!({
      userId: "11111111-1111-1111-1111-111111111111", mode: "grant", amount: 500, reason: "bonus round", confirm: true,
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("cap");
  });

  test("fulfillers get the destination country, never anything finer", async () => {
    const { server, handlers } = fakeServer();
    const row = {
      id: 1, item_name: "Hoodie", option: "M", quantity: 1, status: "pending", display_name: "kid",
      address_country: "Germany", address_city: "Berlin", address_line1: "1 Main St", address_postal: "10115",
      item_region: "EUROPE", price_source_url: "https://shop.example/hoodie", created_at: "2026-12-01T00:00:00Z",
    };
    registerMcpTools(server, fulfiller, { onCall: () => {}, query: async () => [row] });
    for (const [tool, args] of [["orders_queue", {}], ["order_detail", { id: 1 }], ["orders_open_by_country", {}]] as const) {
      const text = (await handlers.get(tool)!(args)).content[0]!.text;
      expect(text).toContain("Germany");
      for (const secret of ["Berlin", "1 Main St", "10115"]) expect(text).not.toContain(secret);
    }
    const sources = (await handlers.get("shop_item_sources")!({ q: "hood" })).content[0]!.text;
    expect(sources).toContain("shop.example");
  });

  test("order_detail and player_detail never return personal columns", async () => {
    const { server, handlers } = fakeServer();
    const dirty = {
      id: 1, item_name: "Hoodie", option: "M", price: 100, quantity: 1, status: "pending", buyer: "kid",
      buyer_note: "ship to 1 Main St", address_line1: "1 Main St", real_name: "Jane Roe", email: "j@example.com", phone: "555",
      display_name: "kid", pixels: 5, created_at: "2026-12-01T00:00:00Z",
    };
    registerMcpTools(server, owner, { onCall: () => {}, query: async () => [dirty] });
    for (const [tool, args] of [["order_detail", { id: 1 }], ["player_detail", { id: "11111111-1111-1111-1111-111111111111" }], ["player_find", { q: "kid" }]] as const) {
      const text = (await handlers.get(tool)!(args)).content[0]!.text;
      for (const secret of ["1 Main St", "Jane Roe", "j@example.com", "555"]) expect(text).not.toContain(secret);
    }
  });

  test("a hardware-only reviewer's queue summary is scoped to hardware", async () => {
    const { server, handlers } = fakeServer();
    const seen: unknown[][] = [];
    const query: McpQuery = async (_text, params) => {
      seen.push([...(params ?? [])]);
      return [];
    };
    registerMcpTools(server, hwReviewer, { onCall: () => {}, query });
    await handlers.get("review_queue_summary")!({});
    expect(seen[0]![0]).toBe("hardware");
  });

  test("project evidence is hidden, with the same words, whether missing or out of scope", async () => {
    const events: McpCallEvent[] = [];
    const { server, handlers } = fakeServer();
    let row: Record<string, unknown> | null = null;
    const query: McpQuery = async () => (row ? [row] : []);
    registerMcpTools(server, hwReviewer, { onCall: (e) => events.push(e), query });
    const missing = await handlers.get("review_project_evidence")!({ id: 1 });
    row = { id: 1, name: "x", status: "shipped", kind: "software", author: "a" };
    const outOfScope = await handlers.get("review_project_evidence")!({ id: 1 });
    expect(missing.isError).toBe(true);
    expect(outOfScope.content[0]!.text).toBe(missing.content[0]!.text);
  });

  test("project evidence never returns personal columns even if the row carries them", async () => {
    const { server, handlers } = fakeServer();
    const dirty = {
      id: 7, name: "Game", status: "shipped", kind: "software", project_type: "web", description: "d",
      repo_url: "https://github.com/a/b", hackatime_seconds: 3600, author: "builder",
      real_name: "Jane Roe", birthday: "2010-01-01", address_line1: "1 Main St", email: "j@example.com",
      slack_id: "U0SECRET123", review_note: "private note", ai_review_text: "private ai",
    };
    const query: McpQuery = async (text) => (text.includes("project_journals") ? [] : [dirty]);
    registerMcpTools(server, reviewer, { onCall: () => {}, query });
    const res = await handlers.get("review_project_evidence")!({ id: 7 });
    const text = res.content[0]!.text;
    for (const secret of ["Jane Roe", "2010-01-01", "1 Main St", "j@example.com", "U0SECRET123", "private note", "private ai"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("Game");
  });

  test("tool failures never echo the driver error and are audited as errors", async () => {
    const events: McpCallEvent[] = [];
    const { server, handlers } = fakeServer();
    const query: McpQuery = async () => {
      throw Object.assign(new Error("select * from users where slack_id = 'U0SECRET'"), { code: "42P01" });
    };
    registerMcpTools(server, owner, { onCall: (e) => events.push(e), query });
    const res = await handlers.get("pixl_stats")!({});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).not.toContain("U0SECRET");
    expect(events[0]).toMatchObject({ tool: "pixl_stats", result: "error", error: "42P01" });
  });

  test("audit targets carry ids, never player Slack ids or search text", async () => {
    const events: McpCallEvent[] = [];
    const { server, handlers } = fakeServer();
    registerMcpTools(server, helper, { onCall: (e) => events.push(e), query: async () => [] });
    await handlers.get("pixl_player")!({ slackId: "U01234567AB" });
    expect(events[0]!.target).toBeNull();
    expect(JSON.stringify(events)).not.toContain("U01234567AB");
  });

  test("orders never expose buyer details", async () => {
    const { server, handlers } = fakeServer();
    const dirty = {
      id: 3, item_name: "Sticker", option: "L", quantity: 1, status: "pending", created_at: "2026-12-01T00:00:00Z",
      mine: false, flagged: false, user_id: "uuid-1", buyer_note: "my address is 1 Main St", tracking: "TRACK", hcb_link: "https://hcb.example/x",
    };
    registerMcpTools(server, fulfiller, { onCall: () => {}, query: async () => [dirty] });
    const res = await handlers.get("orders_queue")!({});
    const text = res.content[0]!.text;
    for (const secret of ["uuid-1", "1 Main St", "TRACK", "hcb.example"]) expect(text).not.toContain(secret);
    expect(text).toContain("Sticker");
  });
});
