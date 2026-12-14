-- OAuth 2.1 for the staff MCP endpoint (internal dashboard, /api/mcp), so
-- claude.ai and desktop clients can use a one-click Connect instead of a
-- hand-pasted token. Registered clients are created by dynamic client
-- registration (/oauth/register). Authorization codes are single-use, short
-- lived, PKCE-bound and stored only as a SHA-256. A finished exchange mints an
-- ordinary mcp_tokens row, so the existing bearer path and role checks are
-- unchanged.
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
create index mcp_oauth_codes_expiry_idx on mcp_oauth_codes (expires_at);
