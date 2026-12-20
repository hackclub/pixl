-- Cache verified Hackatime trust and record when a continuous red period began.
-- Safe to apply if the earlier PR revision already created the cache table.
create table if not exists hackatime_trust (
  user_id     uuid primary key references users(id) on delete cascade,
  trust_level text not null default '',
  checked_at  timestamptz not null default now()
);

alter table hackatime_trust
  add column if not exists slack_id text,
  add column if not exists red_since timestamptz;

create index if not exists hackatime_trust_checked_idx on hackatime_trust (checked_at);
