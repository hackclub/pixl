import type postgres from "postgres";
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

type Db = ReturnType<typeof postgres>;

async function mintToken(
  slackId: string,
  labelRaw: unknown,
  ttlDaysRaw: unknown,
  db: Db,
  replaceSameLabel: boolean,
): Promise<{ token: string; row: McpTokenRow; revoked: number }> {
  const label = cleanLabel(labelRaw);
  if (!label) throw new Error("Give the token a name so you can recognise it later.");
  const token = generateToken();
  const days = clampTtlDays(ttlDaysRaw);
  const { row, revoked } = await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${"mcp_tokens:" + slackId}))`;
    // Reconnecting an OAuth client revokes its earlier token for the same
    // label inside this transaction, so reconnects never run into the
    // active-token cap. If the cap check below still fails, the whole
    // transaction (revocation included) rolls back. Manually minted tokens
    // keep the cap exactly as before.
    let revoked = 0;
    if (replaceSameLabel) {
      const gone = await tx`
        update mcp_tokens set revoked_at = now(), revoked_by = ${slackId}
         where slack_id = ${slackId} and label = ${label}
           and revoked_at is null and expires_at > now()
        returning id`;
      revoked = gone.length;
    }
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
    return { row: asRow(rows[0]!), revoked };
  });
  return { token, row, revoked };
}

export async function createToken(
  slackId: string,
  labelRaw: unknown,
  ttlDaysRaw: unknown,
  db: Db = sql,
): Promise<{ token: string; row: McpTokenRow }> {
  const { token, row } = await mintToken(slackId, labelRaw, ttlDaysRaw, db, false);
  return { token, row };
}

// Mints a token under `label`, first revoking that person's still-active
// tokens with the same label (atomically, in the same transaction). Used for
// OAuth reconnects: every approval mints a fresh token, and without the
// revocation a sixth reconnect would hit the 5-token cap and fail.
export async function createTokenReplacingLabel(
  slackId: string,
  labelRaw: unknown,
  ttlDaysRaw: unknown,
  db: Db = sql,
): Promise<{ token: string; row: McpTokenRow; revoked: number }> {
  return mintToken(slackId, labelRaw, ttlDaysRaw, db, true);
}

// How many of this person's active tokens would still count against the cap
// if the same-label tokens were revoked — i.e. the cap pre-check for
// createTokenReplacingLabel, used before consuming an OAuth code so a
// cap-full failure does not burn it.
export async function activeCountExcludingLabel(
  slackId: string,
  labelRaw: unknown,
  db: Db = sql,
): Promise<number> {
  const label = cleanLabel(labelRaw);
  const [{ n }] = await db`
    select count(*)::int as n from mcp_tokens
     where slack_id = ${slackId} and revoked_at is null and expires_at > now() and label <> ${label}`;
  return Number(n);
}

// Revokes every still-active token of this person under one label. Used
// when a consumed authorization code is presented again (RFC 6749 §10.5 /
// OAuth Security BCP reuse detection): the tokens minted from that code's
// flow are cut off, since a replay suggests the code leaked.
export async function revokeActiveTokensByLabel(
  slackId: string,
  labelRaw: unknown,
  db: Db = sql,
): Promise<number> {
  const label = cleanLabel(labelRaw);
  const rows = await db`
    update mcp_tokens set revoked_at = now(), revoked_by = ${slackId}
     where slack_id = ${slackId} and label = ${label}
       and revoked_at is null and expires_at > now()
    returning id`;
  return rows.length;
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

export async function findTokenByHash(hash: string, db: Db = sql): Promise<McpTokenRow | null> {
  const rows = await db`select id, slack_id, label, prefix, created_at, expires_at, last_used_at, revoked_at from mcp_tokens where token_hash = ${hash} limit 1`;
  return rows[0] ? asRow(rows[0]) : null;
}

// Revokes one token. A non-owner can only revoke their own. Returns whether a
// live token was actually revoked.
export async function revokeToken(id: number, byslackId: string, isOwner: boolean, db: Db = sql): Promise<boolean> {
  const rows = await db`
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
