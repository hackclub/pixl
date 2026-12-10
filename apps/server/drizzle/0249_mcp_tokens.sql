-- Personal access tokens for the staff MCP endpoint (internal dashboard,
-- /api/mcp). A token belongs to one staff member and carries NO power of its
-- own: every call re-resolves that person's current role (owner / reviewer /
-- helper / fulfiller), so removing someone from the team cuts their tokens off
-- at once. Only the SHA-256 of the token is stored; the token is shown once.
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
create index mcp_tokens_slack_idx on mcp_tokens (slack_id, created_at desc);
