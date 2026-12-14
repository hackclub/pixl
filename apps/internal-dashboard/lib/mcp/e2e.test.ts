import { describe, expect, test } from "bun:test";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { resolveAccess, type AdminAccess } from "../roles";
import { registerMcpTools } from "./tools";
import type { McpQuery } from "./safe";

// Drives the real SDK handler exactly as app/api/mcp/route.ts wires it, with a
// stubbed database, to prove tools/list and tools/call work over HTTP and that
// the role decides what a caller can even see.

function access(slackId: string, over: Parameters<typeof resolveAccess>[1]): AdminAccess {
  return resolveAccess({ slackId, name: slackId, exp: 0 }, over)!;
}
const base = { ownerIds: [], secondPassIds: [], adminPermissions: null, isHelper: false, isFulfiller: false };

async function rpc(who: AdminAccess, body: unknown, query: McpQuery = async () => []) {
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: "pixl-staff", version: "1.0.0" });
      registerMcpTools(server, who, { onCall: () => {}, query });
      return server;
    },
    { legacy: "stateless", responseMode: "json" },
  );
  const res = await handler.fetch(
    new Request("https://dash.example/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  await handler.close();
  // 2025-era clients get the stateless transport's SSE framing; 2026 ones plain JSON.
  const data = text.split("\n").find((l) => l.startsWith("data: "));
  return { status: res.status, json: JSON.parse((data ? data.slice(6) : text).trim() || "{}") };
}

describe("staff MCP over the real SDK handler", () => {
  test("tools/list shows a helper only their tools", async () => {
    const helper = access("U0HELP", { ...base, isHelper: true });
    const { status, json } = await rpc(helper, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(status).toBe(200);
    const names = (json.result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain("tickets_open");
    expect(names).not.toContain("owner_audit_log");
    expect(names).not.toContain("review_queue_list");
  });

  test("a helper calling an owner tool is refused by the server itself", async () => {
    const helper = access("U0HELP", { ...base, isHelper: true });
    const { json } = await rpc(helper, {
      jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "owner_team", arguments: {} },
    });
    expect(json.error ?? json.result?.isError).toBeTruthy();
  });

  test("an owner can call an owner tool and gets data back", async () => {
    const owner = access("U0OWNER", { ...base, ownerIds: ["U0OWNER"] });
    const query: McpQuery = async (text) =>
      text.includes("from admins") ? [{ slack_id: "U0REV", permissions: ["review"] }] : [];
    const { json } = await rpc(
      owner,
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "owner_team", arguments: {} } },
      query,
    );
    expect(json.result.content[0].text).toContain("U0REV");
  });

  test("resources/list offers whoami and stats to any staff role", async () => {
    const helper = access("U0HELP", { ...base, isHelper: true });
    const { status, json } = await rpc(helper, { jsonrpc: "2.0", id: 1, method: "resources/list", params: {} });
    expect(status).toBe(200);
    const uris = (json.result.resources as { uri: string }[]).map((r) => r.uri);
    expect(uris).toContain("pixl://whoami");
    expect(uris).toContain("pixl://stats");
  });

  test("resources/read returns the caller's whoami payload", async () => {
    const helper = access("U0HELP", { ...base, isHelper: true });
    const { json } = await rpc(helper, { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "pixl://whoami" } });
    const text = (json.result.contents as { text: string }[])[0]!.text;
    const payload = JSON.parse(text) as { slack_id: string; helper: boolean; tools: string[] };
    expect(payload.slack_id).toBe("U0HELP");
    expect(payload.helper).toBe(true);
    expect(payload.tools).toContain("pixl_whoami");
  });

  test("bad arguments are rejected before any query runs", async () => {
    const owner = access("U0OWNER", { ...base, ownerIds: ["U0OWNER"] });
    let ran = false;
    const { json } = await rpc(
      owner,
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "pixl_project", arguments: { id: "1; drop table users" } } },
      async () => {
        ran = true;
        return [];
      },
    );
    expect(ran).toBe(false);
    expect(json.error ?? json.result?.isError).toBeTruthy();
  });
});
