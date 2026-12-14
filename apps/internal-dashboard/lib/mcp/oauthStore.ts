import { sql } from "../pgCompat";

// DB side of the staff MCP OAuth flow (migration 0250_mcp_oauth.sql). Codes are
// stored only as SHA-256 and are consumed atomically, so a code works once.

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

export async function registerClient(clientId: string, name: string, redirectUris: string[]): Promise<void> {
  await sql`
    insert into mcp_oauth_clients (client_id, client_name, redirect_uris)
    values (${clientId}, ${name}, ${JSON.stringify(redirectUris)}::jsonb)`;
}

export async function findClient(clientId: string): Promise<McpOAuthClient | null> {
  const rows = await sql`select client_id, client_name, redirect_uris from mcp_oauth_clients where client_id = ${clientId} limit 1`;
  const r = rows[0];
  if (!r) return null;
  const uris = typeof r.redirect_uris === "string" ? JSON.parse(r.redirect_uris) : r.redirect_uris;
  return { client_id: String(r.client_id), client_name: String(r.client_name), redirect_uris: uris as string[] };
}

export async function issueCode(codeHash: string, code: McpOAuthCode, ttlMs: number): Promise<void> {
  await sql`
    insert into mcp_oauth_codes (code_hash, client_id, redirect_uri, code_challenge, slack_id, expires_at)
    values (${codeHash}, ${code.client_id}, ${code.redirect_uri}, ${code.code_challenge}, ${code.slack_id},
            now() + (${ttlMs} * interval '1 millisecond'))`;
}

// Atomically marks a live code used and returns it, or null if it is unknown,
// already used or expired. Only the first caller can ever get a row back.
export async function consumeCode(codeHash: string): Promise<McpOAuthCode | null> {
  const rows = await sql`
    update mcp_oauth_codes set used_at = now()
     where code_hash = ${codeHash} and used_at is null and expires_at > now()
    returning client_id, redirect_uri, code_challenge, slack_id`;
  const r = rows[0];
  if (!r) return null;
  return {
    client_id: String(r.client_id),
    redirect_uri: String(r.redirect_uri),
    code_challenge: String(r.code_challenge),
    slack_id: String(r.slack_id),
  };
}
