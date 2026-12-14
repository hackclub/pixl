import type postgres from "postgres";
import { sql } from "../pgCompat";

// DB side of the staff MCP OAuth flow (migration 0250_mcp_oauth.sql). Codes are
// stored only as SHA-256. Looking a code up (findCode) does not burn it: the
// token endpoint verifies the client, redirect and PKCE verifier against the
// looked-up row first, and only then marks it used through consumeCode, which
// is atomic so a code can be exchanged exactly once even if two attempts race.

export type Db = ReturnType<typeof postgres>;

export interface McpOAuthClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
}

export interface McpOAuthCode {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  slack_id: string;
}

function asCode(r: Record<string, unknown>): McpOAuthCode {
  return {
    client_id: String(r.client_id),
    redirect_uri: String(r.redirect_uri),
    code_challenge: String(r.code_challenge),
    slack_id: String(r.slack_id),
  };
}

export async function registerClient(
  clientId: string,
  name: string,
  redirectUris: string[],
  db: Db = sql,
): Promise<void> {
  await db`
    insert into mcp_oauth_clients (client_id, client_name, redirect_uris)
    values (${clientId}, ${name}, ${JSON.stringify(redirectUris)}::jsonb)`;
  // Opportunistic sweep: registrations accumulate (one per Connect per
  // client), so drop code-less clients older than 90 days. A client with
  // any code row (recent flow, or not yet swept) is never touched here.
  await db`
    delete from mcp_oauth_clients c
     where c.created_at < now() - interval '90 days'
       and not exists (select 1 from mcp_oauth_codes x where x.client_id = c.client_id)`;
}

export async function findClient(clientId: string, db: Db = sql): Promise<McpOAuthClient | null> {
  const rows = await db`select client_id, client_name, redirect_uris from mcp_oauth_clients where client_id = ${clientId} limit 1`;
  const r = rows[0];
  if (!r) return null;
  const uris = typeof r.redirect_uris === "string" ? JSON.parse(r.redirect_uris) : r.redirect_uris;
  return { client_id: String(r.client_id), client_name: String(r.client_name), redirect_uris: uris as string[] };
}

export async function issueCode(
  codeHash: string,
  code: McpOAuthCode,
  ttlMs: number,
  db: Db = sql,
): Promise<void> {
  await db`
    insert into mcp_oauth_codes (code_hash, client_id, redirect_uri, code_challenge, slack_id, expires_at)
    values (${codeHash}, ${code.client_id}, ${code.redirect_uri}, ${code.code_challenge}, ${code.slack_id},
            now() + (${ttlMs} * interval '1 millisecond'))`;
  // Codes live 60s but rows would otherwise accumulate forever; approvals are
  // rare (one per Connect), so sweeping expired rows here (expiry index
  // above) is cheap and keeps the table bounded.
  await db`delete from mcp_oauth_codes where expires_at <= now()`;
}

// Looks up a live (unused, unexpired) code WITHOUT marking it used. Returns
// null for an unknown, already used or expired code.
export async function findCode(codeHash: string, db: Db = sql): Promise<McpOAuthCode | null> {
  const rows = await db`
    select client_id, redirect_uri, code_challenge, slack_id from mcp_oauth_codes
     where code_hash = ${codeHash} and used_at is null and expires_at > now()
     limit 1`;
  const r = rows[0];
  return r ? asCode(r as Record<string, unknown>) : null;
}

// Looks up an already-consumed code, for reuse detection: presenting a used
// code again means the token endpoint should cut off the tokens minted from
// that flow (see token/route.ts). Returns null when the code is unknown or
// still unused.
export async function findUsedCode(codeHash: string, db: Db = sql): Promise<McpOAuthCode | null> {
  const rows = await db`
    select client_id, redirect_uri, code_challenge, slack_id from mcp_oauth_codes
     where code_hash = ${codeHash} and used_at is not null
     limit 1`;
  const r = rows[0];
  return r ? asCode(r as Record<string, unknown>) : null;
}

// Atomically marks a live code used and returns it, or null if it is unknown,
// already used or expired. Only the first caller can ever get a row back, so
// verifying (findCode + codeMatches) before calling this cannot let a code be
// redeemed twice.
export async function consumeCode(codeHash: string, db: Db = sql): Promise<McpOAuthCode | null> {
  const rows = await db`
    update mcp_oauth_codes set used_at = now()
     where code_hash = ${codeHash} and used_at is null and expires_at > now()
     returning client_id, redirect_uri, code_challenge, slack_id`;
  const r = rows[0];
  return r ? asCode(r as Record<string, unknown>) : null;
}
