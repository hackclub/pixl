import { sql } from "../pgCompat";
import {
  MAX_ACTIVE_TOKENS,
  clampTtlDays,
  cleanLabel,
  generateToken,
  hashToken,
  tokenPrefix,
  type McpTokenRow,
} from "./tokens";

// DB side of the staff MCP tokens (migration 0249_mcp_tokens.sql). Only the
// SHA-256 of a token is ever stored or compared; the plaintext exists once, in
// the return value of createToken.

function asRow(r: Record<string, unknown>): McpTokenRow {
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return {
    id: Number(r.id),
    slack_id: String(r.slack_id),
    label: String(r.label),
    prefix: String(r.prefix),
    created_at: iso(r.created_at)!,
    expires_at: iso(r.expires_at)!,
    last_used_at: iso(r.last_used_at),
    revoked_at: iso(r.revoked_at),
  };
}

export async function createToken(
  slackId: string,
  labelRaw: unknown,
  ttlDaysRaw: unknown,
): Promise<{ token: string; row: McpTokenRow }> {
  const label = cleanLabel(labelRaw);
  if (!label) throw new Error("Give the token a name so you can recognise it later.");
  const token = generateToken();
  const days = clampTtlDays(ttlDaysRaw);
  const row = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${"mcp_tokens:" + slackId}))`;
    const [{ n }] = await tx`
      select count(*)::int as n from mcp_tokens
      where slack_id = ${slackId} and revoked_at is null and expires_at > now()`;
    if (Number(n) >= MAX_ACTIVE_TOKENS) {
      throw new Error(`You already have ${MAX_ACTIVE_TOKENS} active tokens. Revoke one first.`);
    }
    const rows = await tx`
      insert into mcp_tokens (slack_id, label, token_hash, prefix, expires_at)
      values (${slackId}, ${label}, ${hashToken(token)}, ${tokenPrefix(token)},
              now() + (${days} * interval '1 day'))
      returning id, slack_id, label, prefix, created_at, expires_at, last_used_at, revoked_at`;
    return asRow(rows[0]!);
  });
  return { token, row };
}

export async function listTokensFor(slackId: string): Promise<McpTokenRow[]> {
  const rows = await sql`
    select id, slack_id, label, prefix, created_at, expires_at, last_used_at, revoked_at from mcp_tokens
    where slack_id = ${slackId}
    order by created_at desc limit 50`;
  return rows.map(asRow);
}

// Owners see every active token so they can cut one off; hashes never leave the DB.
export async function listActiveTokens(): Promise<McpTokenRow[]> {
  const rows = await sql`
    select id, slack_id, label, prefix, created_at, expires_at, last_used_at, revoked_at from mcp_tokens
    where revoked_at is null and expires_at > now()
    order by created_at desc limit 200`;
  return rows.map(asRow);
}

export async function findTokenByHash(hash: string): Promise<McpTokenRow | null> {
  const rows = await sql`select id, slack_id, label, prefix, created_at, expires_at, last_used_at, revoked_at from mcp_tokens where token_hash = ${hash} limit 1`;
  return rows[0] ? asRow(rows[0]) : null;
}

// Revokes one token. A non-owner can only revoke their own. Returns whether a
// live token was actually revoked.
export async function revokeToken(id: number, byslackId: string, isOwner: boolean): Promise<boolean> {
  const rows = await sql`
    update mcp_tokens
       set revoked_at = now(), revoked_by = ${byslackId}
     where id = ${id} and revoked_at is null
       and (${isOwner} or slack_id = ${byslackId})
    returning id`;
  return rows.length > 0;
}

// last_used_at is for the person's own "is this still in use" check, not for
// security, so a failed write must never fail the call.
export async function touchToken(id: number): Promise<void> {
  try {
    await sql`update mcp_tokens set last_used_at = now()
               where id = ${id} and (last_used_at is null or last_used_at < now() - interval '1 minute')`;
  } catch (e) {
    console.error("[mcp] touchToken failed", (e as Error).message);
  }
}
