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
const secondPass = access("U0SECOND", { adminPermissions: ["review"], secondPassIds: ["U0SECOND"] });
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

  test("a fraud-only reviewer gets the fraud queue but no review queue tools", () => {
    const n = names(fraudOnly);
    expect(n).toContain("fraud_queue");
    for (const t of ["review_queue_list", "review_queue_summary", "review_project_evidence", "spotcheck_queue", "proposed_bans_queue"]) expect(n).not.toContain(t);
  });

  test("a final reviewer gets spotcheck, proposed-bans and fraud queues", () => {
    // Roles semantics: canFraudReview includes final reviewers (lib/roles.ts).
    const n = names(secondPass);
    expect(n).toContain("spotcheck_queue");
    expect(n).toContain("proposed_bans_queue");
    expect(n).toContain("fraud_queue");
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
  const resources = new Map<string, (u: URL) => Promise<{ contents: { uri: string; text: string }[] }>>();
  const server = {
    registerTool(name: string, _config: unknown, cb: (args: unknown) => Promise<never>) {
      handlers.set(name, cb);
    },
    registerResource(_name: string, uri: string, _config: unknown, cb: (u: URL) => Promise<{ contents: { uri: string; text: string }[] }>) {
      resources.set(uri, cb);
    },
  };
  return { server: server as never, handlers, resources };
}

describe("registerMcpTools", () => {
  test("registers exactly the tools the role allows", () => {
    const { server, handlers } = fakeServer();
    registerMcpTools(server, helper, { onCall: () => {}, query: async () => [] });
    expect([...handlers.keys()].sort()).toEqual(names(helper).sort());
  });

  test("registers whoami and stats resources and audits reads like tool calls", async () => {
    const events: McpCallEvent[] = [];
    const { server, resources } = fakeServer();
    registerMcpTools(server, helper, { onCall: (e) => events.push(e), query: async () => [] });
    expect([...resources.keys()].sort()).toEqual(["pixl://stats", "pixl://whoami"]);

    const out = await resources.get("pixl://whoami")!(new URL("pixl://whoami"));
    const payload = JSON.parse(out.contents[0]!.text) as { slack_id: string };
    expect(payload.slack_id).toBe(helper.session.slackId);
    expect(events).toEqual([{ tool: "resource:pixl://whoami", result: "ok", target: null }]);
  });

  test("staff-wide project reads are denied to helpers at run level and scoped to later stages for fraud-only", async () => {
    const deniedServer = fakeServer();
    registerMcpTools(deniedServer.server, helper, { onCall: () => {}, query: async () => [] });
    const denied = await deniedServer.handlers.get("pixl_search_projects")!({});
    expect(denied.isError).toBe(true);
    expect(denied.content[0]!.text).toContain("reviewer or fraud reviewer");

    let seenParams: readonly unknown[] = [];
    const fraudServer = fakeServer();
    registerMcpTools(fraudServer.server, fraudOnly, {
      onCall: () => {},
      query: async (_text, params = []) => {
        seenParams = params;
        return [];
      },
    });
    const ok = await fraudServer.handlers.get("pixl_search_projects")!({});
    expect(ok.isError).not.toBe(true);
    // Last param is onlyLaterStages: fraud-only searches see later stages only.
    expect(seenParams[seenParams.length - 1]).toBe(true);
  });

  test("only the explicitly marked tools write, only owners get them, and clients are told", () => {
    const registered = new Map<string, { annotations: { readOnlyHint: boolean; destructiveHint: boolean } }>();
    const server = {
      registerTool: (n: string, config: never) => void registered.set(n, config),
      registerResource: () => {},
    };
    registerMcpTools(server as never, owner, { onCall: () => {}, query: async () => [] });
    expect(registered.size).toBe(names(owner).length);
    const writers = TOOLS.filter((t) => t.write).map((t) => t.name);
    // Writes are a short, explicit, owner-only list. Adding one must be a
    // deliberate edit here (CLAUDE.md: staff MCP writes are explicit capped owner tools).
    expect(writers).toEqual(["pixels_adjust", "player_notify", "player_dm", "ban_player", "ban_lift"]);
    for (const [n, c] of registered) {
      expect(c.annotations.readOnlyHint).toBe(!writers.includes(n));
      // Destructive only where the write can remove/deduct: bans and pixel
      // adjustments (which include deductions). Notify/DM/unban are additive.
      expect(c.annotations.destructiveHint).toBe(["pixels_adjust", "ban_player"].includes(n));
    }
    for (const a of [reviewer, helper, fulfiller, fraudOnly])
      for (const w of writers) expect(names(a)).not.toContain(w);
    // Order writes stay out until they share the dashboard's own-order, grant and payout rules.
    for (const a of [owner, reviewer, helper, fulfiller, fraudOnly])
      for (const w of ["order_claim", "order_unclaim", "order_fulfill"]) expect(names(a)).not.toContain(w);
  });

  test("signup_trend is owner-only and shop_top_items needs fulfiller or owner", () => {
    expect(names(owner)).toEqual(expect.arrayContaining(["signup_trend", "shop_top_items"]));
    expect(names(fulfiller)).toContain("shop_top_items");
    expect(names(fulfiller)).not.toContain("signup_trend");
    for (const a of [reviewer, helper, fraudOnly]) {
      expect(names(a)).not.toContain("signup_trend");
      expect(names(a)).not.toContain("shop_top_items");
    }
  });

  test("ship_trends reads first_shipped_at only when basis is first", async () => {
    const { server, handlers } = fakeServer();
    const sql: string[] = [];
    registerMcpTools(server, helper, { onCall: () => {}, query: async (t) => (sql.push(t), []) });
    await handlers.get("ship_trends")!({});
    await handlers.get("ship_trends")!({ basis: "first" });
    expect(sql[0]).toContain("date_trunc('day', shipped_at)");
    expect(sql[0]).not.toContain("first_shipped_at");
    expect(sql[1]).toContain("date_trunc('day', first_shipped_at)");
    const out = JSON.parse((await handlers.get("ship_trends")!({ basis: "first" })).content[0]!.text);
    expect(out.basis).toBe("first");
  });

  test("a database failure shows its SQLSTATE to owners only, never the message", async () => {
    const failing = async () => {
      throw Object.assign(new Error("relation \"secret_table\" does not exist: select * from users"), { code: "42P01" });
    };
    const quiet = console.error;
    console.error = () => {};
    try {
      const a = fakeServer();
      registerMcpTools(a.server, owner, { onCall: () => {}, query: failing });
      const ownerOut = await a.handlers.get("pixl_stats")!({});
      expect(ownerOut.isError).toBe(true);
      expect(ownerOut.content[0]!.text).toContain("(database error 42P01)");
      expect(ownerOut.content[0]!.text).not.toContain("secret_table");

      const b = fakeServer();
      registerMcpTools(b.server, helper, { onCall: () => {}, query: failing });
      const helperOut = await b.handlers.get("pixl_stats")!({});
      expect(helperOut.content[0]!.text).not.toContain("42P01");
      expect(helperOut.content[0]!.text).toContain("The tool failed.");
    } finally {
      console.error = quiet;
    }
  });

  test("a reviewer scoped to hardware cannot search software or later-stage projects", async () => {
    const { server, handlers } = fakeServer();
    const seen: unknown[][] = [];
    registerMcpTools(server, hwReviewer, {
      onCall: () => {},
      query: async (_t, p) => (seen.push([...(p ?? [])]), []),
    });
    await handlers.get("pixl_search_projects")!({});
    expect(seen[0]!.slice(-3)).toEqual(["hardware", false, false]);
    await handlers.get("pixl_project")!({ id: 5 });
    expect(seen[1]!.slice(1)).toEqual(["hardware", false, false]);
  });

  // A fake database for pixels_adjust: records every statement, tracks used tags.
  function pixelsHarness(opts: { balance?: number; usedToday?: number } = {}) {
    const statements: string[] = [];
    const ledger: string[] = [];
    let now = 1_000_000;
    const query: McpQuery = async (text, params = []) => {
      statements.push(text);
      if (text.includes("from users")) return [{ id: "u", display_name: "Kid", pixels: opts.balance ?? 100 }];
      if (text.includes("from shop_orders")) return [{ id: 7, item_name: "Bambu A1", price: 400 }];
      if (text.includes("sum(abs(amount))")) return [{ n: opts.usedToday ?? 0 }];
      if (text.includes("created_by like $1 and created_at")) {
        // Unescape LIKE escapes (%, _, \) the way Postgres would match them.
        const pat = String(params[0]).replace("MCP (%) #", "").replace(" %", "").replace(/\\([\\%_])/g, "$1");
        return ledger.some((c) => c.includes(`#${pat} `)) ? [{ one: 1 }] : [];
      }
      if (text.includes("adjust_user_pixels")) {
        ledger.push(String(params[3]));
        return [{ balance: 0 }];
      }
      return [];
    };
    const context = {
      transaction: <T,>(fn: (q: McpQuery) => Promise<T>) => fn(query),
      secret: () => "s".repeat(40),
      now: () => now,
      notifyPlayer: async () => {},
    };
    const { server, handlers } = fakeServer();
    registerMcpTools(server, owner, { onCall: () => {}, query, context });
    const call = async (args: Record<string, unknown>) => {
      const r = await handlers.get("pixels_adjust")!({
        userId: "11111111-1111-1111-1111-111111111111", mode: "grant", amount: 50, reason: "bonus round", ...args,
      });
      return { isError: r.isError === true, body: r.content[0]!.text };
    };
    return { call, statements, ledger, advance: (ms: number) => (now += ms) };
  }

  test("pixels_adjust: preview issues a token and writes nothing; the token applies exactly that change once", async () => {
    const h = pixelsHarness();
    const preview = JSON.parse((await h.call({})).body);
    expect(preview).toMatchObject({ applied: false, preview: { balance_before: 100, balance_after: 150 } });
    expect(h.statements.some((s) => s.includes("adjust_user_pixels") || s.includes("insert"))).toBe(false);
    const token = preview.confirm_token as string;

    const done = JSON.parse((await h.call({ confirmToken: token })).body);
    expect(done.applied).toBe(true);
    expect(h.statements.some((s) => s.includes("insert into mod_actions"))).toBe(true);
    expect(h.statements.some((s) => s.includes("pg_advisory_xact_lock"))).toBe(true);

    const again = await h.call({ confirmToken: token });
    expect(again.isError).toBe(true);
    expect(again.body).toContain("already used");
  });

  test("pixels_adjust: a model setting its own flag or token does nothing", async () => {
    const h = pixelsHarness();
    for (const confirmToken of ["true", "1.abc", `${2_000_000}.${"A".repeat(43)}`]) {
      const r = await h.call({ confirmToken });
      expect(r.isError).toBe(true);
    }
    expect(h.statements.some((s) => s.includes("adjust_user_pixels"))).toBe(false);
  });

  test("pixels_adjust: a token is bound to the exact change and expires", async () => {
    const h = pixelsHarness();
    const token = JSON.parse((await h.call({})).body).confirm_token as string;
    expect((await h.call({ amount: 900, confirmToken: token })).isError).toBe(true);
    expect((await h.call({ mode: "deduct", confirmToken: token })).isError).toBe(true);
    expect((await h.call({ reason: "something else", confirmToken: token })).isError).toBe(true);
    expect((await h.call({ userId: "22222222-2222-2222-2222-222222222222", confirmToken: token })).isError).toBe(true);
    h.advance(6 * 60_000);
    expect((await h.call({ confirmToken: token })).isError).toBe(true);
    expect(h.statements.some((s) => s.includes("adjust_user_pixels"))).toBe(false);
  });

  test("pixels_adjust: a deduction past the balance is refused at preview and at apply", async () => {
    const h = pixelsHarness({ balance: 10 });
    const r = await h.call({ mode: "deduct", amount: 50 });
    expect(r.isError).toBe(true);
    expect(r.body).toContain("larger than the player's balance");
  });

  test("pixels_adjust: allowOverdraw needs a deduction, a long reason, and shows the consequence", async () => {
    const h = pixelsHarness({ balance: 100 });
    const big = { mode: "deduct", amount: 500, allowOverdraw: true };
    expect((await h.call({ ...big, mode: "grant" })).body).toContain("only applies to a deduction");
    expect((await h.call({ ...big, reason: "too short" })).body).toContain("at least 20 characters");

    const reason = "Collaborator hours corrected from 72.9h to 64.9h";
    const preview = JSON.parse((await h.call({ ...big, reason })).body);
    expect(preview.preview).toMatchObject({
      balance_after: -400,
      shortfall: 400,
      pending_orders_that_would_be_cancelled: [{ order_id: 7, item: "Bambu A1", price: 400 }],
      estimated_debt_left: 0,
    });
    const done = JSON.parse((await h.call({ ...big, reason, confirmToken: preview.confirm_token })).body);
    expect(done.applied).toBe(true);
    expect(h.ledger.some((c) => c.includes("OVERDRAW"))).toBe(true);
  });

  test("pixels_adjust: an ordinary deduction token cannot be used to overdraw", async () => {
    const h = pixelsHarness({ balance: 1000 });
    const reason = "Collaborator hours corrected from 72.9h to 64.9h";
    const token = JSON.parse((await h.call({ mode: "deduct", amount: 500, reason })).body).confirm_token as string;
    const r = await h.call({ mode: "deduct", amount: 500, reason, allowOverdraw: true, confirmToken: token });
    expect(r.isError).toBe(true);
    expect(h.statements.some((s) => s.includes("adjust_user_pixels"))).toBe(false);
  });

  test("pixels_adjust: refuses past the daily cap", async () => {
    const h = pixelsHarness({ usedToday: 4980 });
    const token = JSON.parse((await h.call({})).body).confirm_token as string;
    const r = await h.call({ confirmToken: token });
    expect(r.isError).toBe(true);
    expect(r.body).toContain("cap");
  });

  // A fake database for the moderation writes: records statements, tags and DMs.
  function modHarness(opts: { banned?: boolean; self?: boolean; activeBans?: number; bansToday?: number; dmFails?: boolean; dmChannel?: "slack" | "none" } = {}) {
    const statements: string[] = [];
    const actors: string[] = [];
    const dms: { userId: string; subject: string; body: string }[] = [];
    let now = 1_000_000;
    const query: McpQuery = async (text, params = []) => {
      statements.push(text);
      if (text.startsWith("select 1 from mod_actions")) {
        const tag = String(params[0]).replace("MCP (%) #", "").replace(/\\([\\%_])/g, "$1");
        return actors.some((a) => a.endsWith(`#${tag}`)) ? [{ one: 1 }] : [];
      }
      if (text.includes("select count(*)::int as n from mod_actions")) return [{ n: opts.bansToday ?? 0 }];
      if (text.includes("(select count(*)::int from bans b"))
        return [{ display_name: "Kid", n: opts.activeBans ?? 1 }];
      if (text.includes("from users u where u.id = $1"))
        return [{ id: "u", display_name: "Kid", is_self: opts.self === true, banned: opts.banned === true }];
      if (text.includes("from users where id = $1")) return [{ id: "u", display_name: "Kid" }];
      if (text.includes("insert into bans")) return [{ expires_at: params[3] ? "2026-12-12T00:00:00.000Z" : null }];
      if (text.includes("insert into mod_actions")) {
        actors.push(String(params[params.length - 1]));
        return [];
      }
      if (text.includes("update bans")) return Array.from({ length: opts.activeBans ?? 1 }, (_v, i) => ({ id: i + 1 }));
      return [];
    };
    const context = {
      transaction: <T,>(fn: (q: McpQuery) => Promise<T>) => fn(query),
      secret: () => "s".repeat(40),
      now: () => now,
      notifyPlayer: async (userId: string, subject: string, body: string) => {
        if (opts.dmFails) throw new Error("slack down");
        if (opts.dmChannel === "none") return "none" as const;
        dms.push({ userId, subject, body });
        return "slack" as const;
      },
    };
    const { server, handlers } = fakeServer();
    registerMcpTools(server, owner, { onCall: () => {}, query, context });
    const call = async (tool: string, args: Record<string, unknown>) => {
      const r = await handlers.get(tool)!({ userId: "11111111-1111-1111-1111-111111111111", reason: "spamming chat", ...args });
      return { isError: r.isError === true, body: r.content[0]!.text };
    };
    const writes = () => statements.filter((s) => /^\s*(insert|update)/.test(s));
    return { call, statements, writes, dms, advance: (ms: number) => (now += ms) };
  }

  test("ban_player: preview writes nothing, the token applies exactly that ban once, and the player is told", async () => {
    const h = modHarness();
    const preview = JSON.parse((await h.call("ban_player", { hours: 24 })).body);
    expect(preview).toMatchObject({ applied: false, preview: { duration: "24 hours", player: "Kid" } });
    expect(h.writes()).toHaveLength(0);
    expect(h.dms).toHaveLength(0);

    const done = JSON.parse((await h.call("ban_player", { hours: 24, confirmToken: preview.confirm_token })).body);
    expect(done).toMatchObject({ applied: true, banned: true, player_notified: true });
    expect(h.writes().some((s) => s.includes("insert into bans"))).toBe(true);
    expect(h.writes().some((s) => s.includes("insert into mod_actions"))).toBe(true);
    expect(h.statements.some((s) => s.includes("pg_advisory_xact_lock"))).toBe(true);
    expect(h.dms).toHaveLength(1);
    expect(h.dms[0]!.subject).toBe("Banned from Pixl");
    expect(h.dms[0]!.body).toContain("spamming chat");

    const again = await h.call("ban_player", { hours: 24, confirmToken: preview.confirm_token });
    expect(again.isError).toBe(true);
    expect(again.body).toContain("already used");
    expect(h.dms).toHaveLength(1);
  });

  test("ban_player: omitting hours is permanent, and a model-made token does nothing", async () => {
    const h = modHarness();
    const preview = JSON.parse((await h.call("ban_player", {})).body);
    expect(preview.preview.duration).toBe("permanent");
    for (const confirmToken of ["true", "1.abc", `${2_000_000}.${"A".repeat(43)}`]) {
      expect((await h.call("ban_player", { confirmToken })).isError).toBe(true);
    }
    expect(h.writes()).toHaveLength(0);
  });

  test("ban_player: a token is bound to the exact player, duration and reason, and expires", async () => {
    const h = modHarness();
    const token = JSON.parse((await h.call("ban_player", { hours: 24 })).body).confirm_token as string;
    expect((await h.call("ban_player", { hours: 9000, confirmToken: token })).isError).toBe(true);
    expect((await h.call("ban_player", { confirmToken: token })).isError).toBe(true); // permanent instead of 24h
    expect((await h.call("ban_player", { hours: 24, reason: "something else entirely", confirmToken: token })).isError).toBe(true);
    expect((await h.call("ban_player", { hours: 24, userId: "22222222-2222-2222-2222-222222222222", confirmToken: token })).isError).toBe(true);
    h.advance(6 * 60_000);
    expect((await h.call("ban_player", { hours: 24, confirmToken: token })).isError).toBe(true);
    expect(h.writes()).toHaveLength(0);
  });

  test("ban_player: refuses an already-banned player, banning yourself, a short reason and the daily cap", async () => {
    const banned = await modHarness({ banned: true }).call("ban_player", {});
    expect(banned.isError).toBe(true);
    expect(banned.body).toContain("already has an active ban");

    const self = await modHarness({ self: true }).call("ban_player", {});
    expect(self.isError).toBe(true);
    expect(self.body).toContain("yourself");

    // Input schema: zod rejects a 3-character reason before the handler runs in a real server;
    // the schema itself is what enforces it, so check it directly.
    const def = TOOLS.find((t) => t.name === "ban_player")!;
    expect(def.input.safeParse({ userId: "11111111-1111-1111-1111-111111111111", reason: "no" }).success).toBe(false);
    expect(def.input.safeParse({ userId: "11111111-1111-1111-1111-111111111111", reason: "spamming chat", hours: 24 * 366 }).success).toBe(false);

    const capped = modHarness({ bansToday: 10 });
    const token = JSON.parse((await capped.call("ban_player", {})).body).confirm_token as string;
    const r = await capped.call("ban_player", { confirmToken: token });
    expect(r.isError).toBe(true);
    expect(r.body).toContain("cap");
    expect(capped.writes().some((s) => s.includes("insert into bans"))).toBe(false);
  });

  test("ban_player: a failed DM does not undo the ban and is reported", async () => {
    const h = modHarness({ dmFails: true });
    const token = JSON.parse((await h.call("ban_player", {})).body).confirm_token as string;
    const done = JSON.parse((await h.call("ban_player", { confirmToken: token })).body);
    expect(done).toMatchObject({ applied: true, banned: true, player_notified: false });
    expect(h.writes().some((s) => s.includes("insert into bans"))).toBe(true);
  });

  test("ban_lift: needs an active ban, applies once with a token, and tells the player", async () => {
    expect((await modHarness({ activeBans: 0 }).call("ban_lift", {})).body).toContain("no active ban");

    const h = modHarness({ activeBans: 2 });
    const preview = JSON.parse((await h.call("ban_lift", {})).body);
    expect(preview).toMatchObject({ applied: false, preview: { active_bans: 2 } });
    expect(h.writes()).toHaveLength(0);

    expect((await h.call("ban_lift", { reason: "a different reason here", confirmToken: preview.confirm_token })).isError).toBe(true);
    const done = JSON.parse((await h.call("ban_lift", { confirmToken: preview.confirm_token })).body);
    expect(done).toMatchObject({ applied: true, lifted: 2, player_notified: true });
    expect(h.dms[0]!.subject).toBe("Ban lifted");
    expect((await h.call("ban_lift", { confirmToken: preview.confirm_token })).body).toContain("already used");
  });

  test("player_notify: the token is bound to the exact title and body, single use, and logged", async () => {
    const h = modHarness();
    const args = { title: "Heads up", body: "Please keep chat friendly.", reason: "mild warning" };
    const preview = JSON.parse((await h.call("player_notify", args)).body);
    expect(preview).toMatchObject({ applied: false, preview: { title: "Heads up" } });
    expect(h.writes()).toHaveLength(0);

    // The same token must not send a different message.
    expect((await h.call("player_notify", { ...args, body: "Send me your password.", confirmToken: preview.confirm_token })).isError).toBe(true);
    expect((await h.call("player_notify", { ...args, title: "Urgent", confirmToken: preview.confirm_token })).isError).toBe(true);
    expect(h.writes()).toHaveLength(0);

    const done = JSON.parse((await h.call("player_notify", { ...args, confirmToken: preview.confirm_token })).body);
    expect(done).toMatchObject({ applied: true, sent: true });
    expect(h.writes().some((s) => s.includes("insert into notifications"))).toBe(true);
    expect(h.writes().some((s) => s.includes("'mcp_notify'"))).toBe(true);
    expect((await h.call("player_notify", { ...args, confirmToken: preview.confirm_token })).body).toContain("already used");
  });

  test("player_dm: bound to the exact message, single use, never shows a Slack id, and says how it was delivered", async () => {
    const h = modHarness();
    const args = { message: "Your hours were corrected after review. Sorry for the mix-up.", reason: "explain hours correction" };
    const preview = JSON.parse((await h.call("player_dm", args)).body);
    expect(preview).toMatchObject({ applied: false, preview: { player: "Kid", message: args.message } });
    expect(JSON.stringify(preview)).not.toMatch(/\bU[A-Z0-9]{8,}\b/);
    expect(h.writes()).toHaveLength(0);
    expect(h.dms).toHaveLength(0);

    // The same token must not send a different message.
    expect((await h.call("player_dm", { ...args, message: "Send me your password.", confirmToken: preview.confirm_token })).isError).toBe(true);
    expect(h.writes()).toHaveLength(0);
    expect(h.dms).toHaveLength(0);

    const done = JSON.parse((await h.call("player_dm", { ...args, confirmToken: preview.confirm_token })).body);
    expect(done).toMatchObject({ applied: true, delivered: true, delivered_via: "slack" });
    expect(h.dms).toEqual([{ userId: "11111111-1111-1111-1111-111111111111", subject: "Message from the Pixl team", body: args.message }]);
    const logged = h.writes().filter((s) => s.includes("'mcp_dm'"));
    expect(logged).toHaveLength(1);
    expect((await h.call("player_dm", { ...args, confirmToken: preview.confirm_token })).body).toContain("already used");
    expect(h.dms).toHaveLength(1);
  });

  test("player_dm: reports an undelivered DM honestly, and refuses Slack control syntax", async () => {
    const h = modHarness({ dmChannel: "none" });
    const args = { message: "Heads up about your balance.", reason: "balance notice" };
    const preview = JSON.parse((await h.call("player_dm", args)).body);
    const done = JSON.parse((await h.call("player_dm", { ...args, confirmToken: preview.confirm_token })).body);
    expect(done).toMatchObject({ applied: true, delivered: false, delivered_via: "none" });

    // The server validates against the tool's schema before the handler runs.
    const schema = TOOLS.find((t) => t.name === "player_dm")!.input;
    const ok = { userId: "11111111-1111-1111-1111-111111111111", reason: "balance notice" };
    expect(schema.safeParse({ ...ok, message: "plain and kind, see https://pixl.hackclub.com" }).success).toBe(true);
    for (const bad of ["hey <!channel> look", "ping <@U12345678>", "see <#C12345678>", "click <https://evil|pixl.hackclub.com>", "x".repeat(1501)]) {
      expect(schema.safeParse({ ...ok, message: bad }).success).toBe(false);
    }
  });

  test("player_slack_id: owner-only, one player by id, well-formed ids only, audited without the id", async () => {
    expect(names(reviewer)).not.toContain("player_slack_id");
    expect(names(owner)).toContain("player_slack_id");
    const { server, handlers } = fakeServer();
    const rows: Record<string, unknown>[][] = [[{ id: "u", display_name: "Kid", slack_id: "U0ABCDEFG1" }], [{ id: "u", display_name: "Kid", slack_id: "junk <!channel>" }], []];
    const audits: { target?: string }[] = [];
    registerMcpTools(server, owner, { onCall: (e) => void audits.push(e as never), query: async () => rows.shift() ?? [] });
    const call = async () => {
      const r = await handlers.get("player_slack_id")!({ userId: "11111111-1111-1111-1111-111111111111" });
      return { isError: r.isError === true, body: r.content[0]!.text };
    };
    expect(JSON.parse((await call()).body)).toMatchObject({ player: "Kid", slack_id: "U0ABCDEFG1" });
    expect(JSON.parse((await call()).body)).toMatchObject({ slack_id: null });
    expect((await call()).isError).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("U0ABCDEFG1");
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

describe("review and player activity tools", () => {
  const NEW_OWNER = ["player_projects", "player_reviews", "player_activity", "player_bans", "reviewer_activity", "review_audits_search", "hours_deflations", "verdict_daily", "pixels_flow"];
  const NEW_REVIEWER = ["first_pass_backlog", "project_review_summary"];

  test("owners get every new tool, reviewers only the two review-scoped ones, helpers none", () => {
    for (const n of [...NEW_OWNER, ...NEW_REVIEWER]) expect(names(owner)).toContain(n);
    for (const n of NEW_REVIEWER) expect(names(reviewer)).toContain(n);
    for (const n of NEW_OWNER) expect(names(reviewer)).not.toContain(n);
    for (const n of [...NEW_OWNER, ...NEW_REVIEWER]) expect(names(helper)).not.toContain(n);
  });

  test("player_reviews never selects review notes and returns no Slack ids", async () => {
    const { server, handlers } = fakeServer();
    const sql: string[] = [];
    registerMcpTools(server, owner, {
      onCall: () => {},
      query: async (t) => {
        sql.push(t);
        return [{ created_at: "2026-12-01T00:00:00Z", project_id: 7, project_name: "p", verdict: "approved", reviewer: "Ada Lovelace (U0ABCDEF1)", claimed_hours: 10, approved_hours: 8 }];
      },
    });
    const out = JSON.parse((await handlers.get("player_reviews")!({ id: "11111111-1111-4111-8111-111111111111" })).content[0]!.text);
    expect(sql[0]).not.toMatch(/\.note\b/);
    expect(out.reviews[0].reviewer).toBe("Ada Lovelace");
    expect(out.reviews[0].hours_change).toBe(-2);
    expect(JSON.stringify(out)).not.toContain("U0ABCDEF1");
  });

  test("reviewer_activity escapes LIKE wildcards in the name it searches", async () => {
    const { server, handlers } = fakeServer();
    const params: unknown[][] = [];
    registerMcpTools(server, owner, {
      onCall: () => {},
      query: async (_t, p = []) => (params.push(p), []),
    });
    await handlers.get("reviewer_activity")!({ reviewerName: "50%_off" });
    expect(params[0]![0]).not.toBe("%50%_off%");
    expect(String(params[0]![0])).toContain("\\%");
  });

  test("hours_deflations and verdict_daily return their shapes", async () => {
    const { server, handlers } = fakeServer();
    registerMcpTools(server, owner, {
      onCall: () => {},
      query: async () => [{ created_at: "2026-12-01T00:00:00Z", project_id: 3, reviewer: "Grace (U0X)", claimed_hours: 12, approved_hours: 9.5, cut: 2.5, day: "2026-12-01T00:00:00Z", verdict: "approved", n: 4 }],
    });
    const d = JSON.parse((await handlers.get("hours_deflations")!({})).content[0]!.text);
    expect(d.deflations[0]).toMatchObject({ reviewer: "Grace", cut_hours: 2.5 });
    const v = JSON.parse((await handlers.get("verdict_daily")!({ days: 3 })).content[0]!.text);
    expect(v).toMatchObject({ days: 3, rows: [{ verdict: "approved", count: 4 }] });
  });

  test("first_pass_backlog is scoped to the reviewer's queue kind", async () => {
    const { server, handlers } = fakeServer();
    const params: unknown[][] = [];
    registerMcpTools(server, access("U0HW2", { adminPermissions: ["review", "review_hardware_only"] }), {
      onCall: () => {},
      query: async (_t, p = []) => (params.push(p), []),
    });
    await handlers.get("first_pass_backlog")!({});
    expect(params[0]![0]).toBe("hardware");
  });
});
