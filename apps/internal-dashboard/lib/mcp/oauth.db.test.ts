import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { codeMatches, hashCode, newCode, oauthTokenLabel, pkceS256 } from "./oauth";
import { consumeCode, findClient, findCode, findUsedCode, issueCode, registerClient } from "./oauthStore";
import { hashToken, tokenState } from "./tokens";
import { activeCountExcludingLabel, createToken, createTokenReplacingLabel, findTokenByHash, revokeActiveTokensByLabel, revokeToken } from "./tokenStore";

// Disposable-database tests for the OAuth code store and the token cap
// (migrations 0249/0250 DDL reproduced below). Skipped unless
// PIXL_TEST_DATABASE_URL points at a disposable Postgres, like the other
// *.db.test.ts suites.
const adminUrl = process.env.PIXL_TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

const VERIFIER = "A".repeat(48);
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

suite("staff MCP OAuth codes and tokens", () => {
  const name = "pixl_oauth_" + randomBytes(5).toString("hex");
  const admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
  let db: ReturnType<typeof postgres>;

  const freshId = (prefix: string) => prefix + randomBytes(6).toString("hex");

  beforeAll(async () => {
    await admin.unsafe("create database " + name);
    const url = new URL(adminUrl!);
    url.pathname = "/" + name;
    db = postgres(url.toString(), { max: 5, onnotice: () => {} });
    await db.unsafe(`
      create table mcp_tokens (
        id           bigserial primary key,
        slack_id     text not null,
        label        text not null,
        token_hash   text not null unique,
        prefix       text not null,
        created_at   timestamptz not null default now(),
        expires_at   timestamptz not null,
        last_used_at timestamptz,
        revoked_at   timestamptz,
        revoked_by   text
      );
      create table mcp_oauth_clients (
        client_id     text primary key,
        client_name   text not null,
        redirect_uris jsonb not null,
        created_at    timestamptz not null default now()
      );
      create table mcp_oauth_codes (
        code_hash      text primary key,
        client_id      text not null references mcp_oauth_clients (client_id) on delete cascade,
        redirect_uri   text not null,
        code_challenge text not null,
        slack_id       text not null,
        created_at     timestamptz not null default now(),
        expires_at     timestamptz not null,
        used_at        timestamptz
      );
    `);
  });

  afterAll(async () => {
    await db?.end();
    await admin.unsafe("drop database " + name + " with (force)");
    await admin.end();
  });

  test("a wrong verifier does not burn the code; a verified code redeems exactly once", async () => {
    const clientId = freshId("pxc_");
    const slackId = freshId("U");
    await registerClient(clientId, "Test App", [REDIRECT], db);
    expect((await findClient(clientId, db))?.redirect_uris).toEqual([REDIRECT]);

    const code = newCode();
    const codeHash = hashCode(code);
    await issueCode(
      codeHash,
      { client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkceS256(VERIFIER), slack_id: slackId },
      60_000,
      db,
    );

    // Wrong verifier: the lookup matches nothing, and the code is still live
    // afterwards, so the legitimate exchange can still happen.
    const candidate = await findCode(codeHash, db);
    expect(candidate).not.toBeNull();
    expect(codeMatches(candidate!, clientId, REDIRECT, "B".repeat(48))).toBe(false);
    expect(await findCode(codeHash, db)).not.toBeNull();

    // Correct verifier: consume succeeds once, then the code is gone for good.
    expect(codeMatches(candidate!, clientId, REDIRECT, VERIFIER)).toBe(true);
    const consumed = await consumeCode(codeHash, db);
    expect(consumed?.client_id).toBe(clientId);
    expect(consumed?.slack_id).toBe(slackId);
    expect(await findCode(codeHash, db)).toBeNull();
    expect(await consumeCode(codeHash, db)).toBeNull();
  });

  test("an expired code can be neither found nor consumed, and issuing sweeps expired rows", async () => {
    const clientId = freshId("pxc_");
    await registerClient(clientId, "Test App", [REDIRECT], db);
    const codeHash = hashCode(newCode());
    await issueCode(
      codeHash,
      { client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkceS256(VERIFIER), slack_id: freshId("U") },
      -60_000,
      db,
    );
    expect(await findCode(codeHash, db)).toBeNull();
    expect(await consumeCode(codeHash, db)).toBeNull();

    // Rows that expire later are swept by the next issued code.
    const staleHash = hashCode(newCode());
    await db`
      insert into mcp_oauth_codes (code_hash, client_id, redirect_uri, code_challenge, slack_id, expires_at)
      values (${staleHash}, ${clientId}, ${REDIRECT}, ${pkceS256(VERIFIER)}, ${freshId("U")}, now() - interval '1 minute')`;
    const freshHash = hashCode(newCode());
    await issueCode(
      freshHash,
      { client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkceS256(VERIFIER), slack_id: freshId("U") },
      60_000,
      db,
    );
    expect(await findCode(freshHash, db)).not.toBeNull();
    const [{ n }] = await db`select count(*)::int as n from mcp_oauth_codes where expires_at <= now()`;
    expect(Number(n)).toBe(0);
  });

  test("reconnecting six times replaces the same-label OAuth token instead of hitting the cap", async () => {
    const slackId = freshId("U");
    const label = oauthTokenLabel(REDIRECT);
    let previousRevoked = -1;
    for (let i = 0; i < 6; i += 1) {
      const minted = await createTokenReplacingLabel(slackId, label, 30, db);
      expect(minted.token.startsWith("pxm_")).toBe(true);
      previousRevoked = minted.revoked;
    }
    expect(previousRevoked).toBe(1);

    const active = await db`
      select label, count(*)::int as n from mcp_tokens
       where slack_id = ${slackId} and revoked_at is null and expires_at > now()
       group by label`;
    expect(active).toHaveLength(1);
    expect(String(active[0]!.label)).toBe(label);
    expect(Number(active[0]!.n)).toBe(1);
  });

  test("the 5-token cap still applies to manual tokens, and replacing frees only its own label", async () => {
    const slackId = freshId("U");
    for (let i = 1; i <= 5; i += 1) {
      await createToken(slackId, `manual-${i}`, 30, db);
    }

    // A sixth manual token is refused, and so is an OAuth token under a new
    // label (there is no same-label token to revoke).
    let manualError = "";
    try {
      await createToken(slackId, "manual-6", 30, db);
    } catch (e) {
      manualError = (e as Error).message;
    }
    expect(manualError).toMatch(/already have 5 active tokens/);

    let oauthErrorText = "";
    try {
      await createTokenReplacingLabel(slackId, oauthTokenLabel(REDIRECT), 30, db);
    } catch (e) {
      oauthErrorText = (e as Error).message;
    }
    expect(oauthErrorText).toMatch(/already have 5 active tokens/);

    // The pre-check used before consuming a code sees the same picture:
    // 5 counting tokens, or 4 once the same-label one is excluded.
    expect(await activeCountExcludingLabel(slackId, oauthTokenLabel(REDIRECT), db)).toBe(5);
    expect(await activeCountExcludingLabel(slackId, "manual-1", db)).toBe(4);

    // Replacing an existing label revokes that token and mints in its place.
    const replaced = await createTokenReplacingLabel(slackId, "manual-1", 30, db);
    expect(replaced.revoked).toBe(1);
    const [{ n }] = await db`
      select count(*)::int as n from mcp_tokens
       where slack_id = ${slackId} and revoked_at is null and expires_at > now()`;
    expect(Number(n)).toBe(5);
  });

  test("a consumed code is findable for reuse detection, and its same-label tokens can be cut off", async () => {
    const clientId = freshId("pxc_");
    const slackId = freshId("U");
    await registerClient(clientId, "Test App", [REDIRECT], db);
    const codeHash = hashCode(newCode());
    await issueCode(
      codeHash,
      { client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkceS256(VERIFIER), slack_id: slackId },
      60_000,
      db,
    );
    expect(await findUsedCode(codeHash, db)).toBeNull();
    await consumeCode(codeHash, db);
    const used = await findUsedCode(codeHash, db);
    expect(used?.slack_id).toBe(slackId);

    await createTokenReplacingLabel(slackId, oauthTokenLabel(REDIRECT), 30, db);
    await createToken(slackId, "manual-keep", 30, db);
    expect(await revokeActiveTokensByLabel(slackId, oauthTokenLabel(REDIRECT), db)).toBe(1);
    expect(await activeCountExcludingLabel(slackId, "never-used-label", db)).toBe(1);
  });

  test("registering sweeps code-less clients older than 90 days but keeps ones with codes", async () => {
    const staleId = freshId("pxc_");
    const staleWithCode = freshId("pxc_");
    for (const id of [staleId, staleWithCode]) {
      await db`insert into mcp_oauth_clients (client_id, client_name, redirect_uris, created_at)
               values (${id}, ${"Stale"}, ${JSON.stringify([REDIRECT])}::jsonb, now() - interval '100 days')`;
    }
    await db`insert into mcp_oauth_codes (code_hash, client_id, redirect_uri, code_challenge, slack_id, expires_at)
             values (${hashCode(newCode())}, ${staleWithCode}, ${REDIRECT}, ${pkceS256(VERIFIER)}, ${freshId("U")}, now() + interval '1 minute')`;

    await registerClient(freshId("pxc_"), "Fresh", [REDIRECT], db);

    expect(await findClient(staleId, db)).toBeNull();
    expect(await findClient(staleWithCode, db)).not.toBeNull();
  });

  test("a token revoked by hash (the RFC 7009 path) stops being active", async () => {
    const slackId = freshId("U");
    const { token } = await createTokenReplacingLabel(slackId, oauthTokenLabel(REDIRECT), 30, db);

    const row = await findTokenByHash(hashToken(token), db);
    expect(row).not.toBeNull();
    expect(tokenState(row!, Date.now())).toBe("active");

    expect(await revokeToken(row!.id, row!.slack_id, false, db)).toBe(true);
    const after = await findTokenByHash(hashToken(token), db);
    expect(tokenState(after!, Date.now())).toBe("revoked");
    // Revoking again does nothing.
    expect(await revokeToken(row!.id, row!.slack_id, false, db)).toBe(false);
  });
});
