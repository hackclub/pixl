-- Cached Hackatime trust factor per player, used by the server's automatic
-- red-trust enforcement sweep (src/hackatimeTrust.ts). Checking every player
-- through Hackatime's public API on every sweep would hammer that service, so
-- the sweep works through stale rows and re-checks each player periodically.
-- A red result (Hackatime's fraud-conviction flag) is enforced by inserting a
-- normal ban row (so HTTP, login and WebSocket enforcement all apply), then
-- cancelling open orders through the same cancel RPCs the dashboard uses and
-- notifying the player.
--
-- Run against the orchard/CNPG database. Safe to re-run.

create table if not exists hackatime_trust (
  user_id     uuid primary key references users(id) on delete cascade,
  trust_level text not null default '',
  checked_at  timestamptz not null default now()
);

create index if not exists hackatime_trust_checked_idx on hackatime_trust (checked_at);
