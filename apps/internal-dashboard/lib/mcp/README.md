# Staff MCP

A role-gated MCP endpoint (reads, plus a few capped owner-only writes) at `/api/mcp` on the internal dashboard
(`dash.pixl.hackclub.com`). Any staff role can use it from Claude Code, Claude
Desktop or another MCP client, and sees only the tools their role allows.

## Why it lives here

The dashboard already owns the role rules (`lib/roles.ts`), the audit log and the
review/ticket/order queries. Hosting the MCP next to them means there is one
definition of who may do what, and a reviewer needs no checkout, no Bun and no
shared secret: one URL and a personal token.

Do **not** point a generic database MCP (Orchard, raw Postgres) at production
instead. Read-only SQL is still full-database access: it can select every legal
name, birthday and address, send them to a model provider, bypass the PII role
rules and leave no per-tool audit.

## Authorization

- **Identity**: a personal access token (`pxm_` + 256 random bits) minted on the
  `/mcp` page by someone who is already signed in through Hack Club Auth and
  holds a staff role. Only its SHA-256 is stored (`mcp_tokens`, migration 0249).
  It is shown once.
- **Power**: none of its own. Every request re-resolves the owner's role from
  `ADMIN_SLACK_IDS` and the `admins` / `helpers` / `fulfillers` tables
  (`accessFor`, with a 30-second in-process cache in production, so a
  table-based demotion takes effect within ≤30s; env-based owners are exempt).
  Remove someone from the team and their tokens stop working accordingly. A
  token can never do more than its owner can in the dashboard — including
  project reads, which are reviewer-or-fraud work (fraud-only tokens see
  fraud-stage projects only).
- **Tools**: registered per role (`tools/list` shows exactly what the caller may
  use) and checked again on every call. See the role column below.
- **Limits**: 5 active tokens per person, 90 days maximum (30 default),
  120 calls a minute per token, 64 KiB request bodies, 150 KB responses.
  Owners can see and revoke everyone's tokens on `/mcp`.
- **Transport hygiene**: no cookies are read; a request carrying an `Origin`
  header (a browser) is refused; a token in the query string is refused;
  responses are `no-store`.
- **Audit**: each call writes `mcp.<tool>` to `audit_log` with the person's
  Slack id, an opaque target (e.g. `project:42`) and the result. Search text,
  player Slack ids and tokens are never recorded.

Claude Code, Desktop and other desktop clients can send a configured bearer
header. Claude.ai web connectors instead use the OAuth 2.1 flow in
`app/oauth/*`: authorization code with PKCE (S256), dynamic client
registration restricted to Claude's hosts and loopback callbacks, and a consent
page in front of the normal Hack Club sign-in with the same staff-role check
on top. A finished exchange mints an ordinary `pxm_` token above (30 days), so
the bearer path and role checks are unchanged. Reconnecting revokes the
earlier OAuth token for the same redirect host (`OAuth: <host>`), so repeated
Connects never run into the 5-token cap; the cap still applies to tokens
minted by hand on `/mcp`.

## Tools

| Tool | Role | Returns |
| --- | --- | --- |
| `pixl_whoami` | any staff | Your current roles and the tools they unlock |
| `pixl_stats` | any staff | Aggregate player, project, verdict counts |
| `pixl_search_projects` | any staff | Live projects by title, status, ship date |
| `pixl_project` | any staff | One live project's public fields |
| `pixl_player` | helper | One player by exact Slack id: display name, counts, hours |
| `tickets_open` | helper | Support tickets (no Slack ids, no thread replies) |
| `review_queue_summary` | reviewer | Queue counts within your hardware/software scope |
| `review_queue_list` | reviewer | First-pass projects you may open (same lock rules as the queue page) |
| `fraud_queue` | fraud reviewer | Fraud-review queue (claimed projects flagged, as on the dashboard) |
| `spotcheck_queue` | final reviewer | Second-review/spot-check projects ready for a final look |
| `proposed_bans_queue` | final reviewer | Projects parked with a proposed first-pass ban |
| `review_project_evidence` | reviewer | Public fields, hours, AI pre-check status, journal entries |
| `review_my_activity` | reviewer | Your own verdict counts, 7 and 30 days |
| `orders_queue` | fulfiller | Orders for fulfilment with destination country and shop region; no buyer identity or street address |
| `orders_open_by_country` | fulfiller | Open orders grouped by country and item, for batching and local-supplier hunts |
| `shop_item_sources` | fulfiller | Per-region price, supplier and alternate links for an item |
| `project_timeline` | reviewer | A project's events in order: ships, verdicts and notes to the maker, pixel credits, journals |
| `order_detail` | fulfiller | One order in full, with country, shop region and supplier links; no street address or buyer note |
| `player_find` | owner | Players by display name or exact Slack id, with balance |
| `player_slack_id` | owner | One player's Slack user id by player id (the only tool that returns one; audited without it) |
| `player_detail` | owner | One player: projects, pixel ledger, moderation log, bans, orders |
| `pixels_ledger` | owner | Recent pixel transactions, filterable by player |
| `project_full` | owner | Every staff-visible project field, any status, plus per-member hours and pixels credited |
| `pixels_adjust` | owner, **writes** | Grant or deduct pixels (preview, then the confirm token). A deduction past the balance is refused unless `allowOverdraw: true` is set (20+ char reason, preview lists the pending orders it would cancel, token bound to the overdraw) |
| `player_notify` | owner, **writes** | In-game notification to one player (token bound to the exact text; 50 a day) |
| `player_dm` | owner, **writes** | Slack DM to one player by player id, via Pixo with email fallback; never accepts or returns a Slack id (token bound to the exact message; 20 a day; reports which channel delivered) |
| `ban_player` | owner, **writes** | Temporary or permanent ban with a DM or email to the player (10 a day; refuses already-banned and yourself) |
| `ban_lift` | owner, **writes** | Lift a player's active bans, with a DM or email |
| `owner_audit_log` | owner | Recent audit rows (no IP, user agent or metadata) |
| `owner_team` | owner | Who holds which staff role |
| `shop_stock` | fulfiller | Low/out-of-stock options per item, region and choice |
| `flagged_orders` | fulfiller | Over-budget flagged orders with cost ceiling |
| `order_cost_check` | fulfiller | Actual cost vs dollar ceiling for one order |
| `grant_queue` | fulfiller | Pending grant orders with face value |
| `supplier_link_check` | fulfiller | Supplier URL health check |
| `review_stats` | owner | Reviewer throughput and weekly-minimum progress |
| `referrals` | owner | Referral status and payouts |
| `reports_open` | owner | Open player reports and violations |
| `ship_trends` | any staff | Ships per day over the last N days; `basis: first` counts each project once, on its first ship |
| `review_turnaround` | reviewer | Median/avg hours from ship to verdict |
| `level_distribution` | owner | Player counts per level, computed from lifetime RE |
| `signup_trend` | owner | New players per day over the last N days |
| `shop_top_items` | fulfiller | Most ordered shop items over the last N days |
| `hackatime_by_type` | owner | Tracked hours by project type |
| `bans_active` | owner | Currently active bans |
| `violations_recent` | owner | Violation counts and recent entries |
| `events_active` | any staff | Currently live events |
| `events_upcoming` | any staff | Upcoming events |
| `shop_catalog` | fulfiller | Shop items with region, price, category, discount |
| `stuck_orders` | fulfiller | Claimed orders stale beyond N days |
| `notification_stats` | owner | Unread counts and 24h delivery volume |
| `community_goal_progress` | any staff | Active community goals: ships in-window vs target |
| `bounty_claims` | reviewer | Bounty payouts awarded by final reviewers |
| `shop_personal_items` | owner | Reserved (per-player) shop items |
| `player_timeline` | owner | Everything that happened to one player, in order |
| `reviewer_leaderboard` | owner | Review counts and approved hours per reviewer, ranked |
| `shop_discounts` | fulfiller | Shop items currently on discount |
| `order_unfulfillments` | fulfiller | Undone fulfillment attempts for one order |
| `player_orders_summary` | owner | Order counts by status for one player, plus recent orders |
| `moderation_search` | owner | `mod_actions` rows by action prefix, actor or window |
| `ticket_search` | helper | Tickets whose title/description contains a substring |
| `ticket_stats` | helper | Open/closed ticket counts, oldest open age, throughput |
| `referral_leaderboard` | owner | Top referrers by rewarded referrals and pixels earned |
| `player_retention` | owner | New players per week and how many shipped |
| `player_projects` | owner | Every project one player owns, any status, with the latest verdict |
| `player_reviews` | owner | Every review verdict on a player's projects, oldest first (no notes) |
| `player_activity` | owner | One player's aggregates: projects, verdicts, hours, pixels, bans, orders, last activity |
| `player_bans` | owner | Ban history for one player, lifted ones included (no reasons) |
| `reviewer_activity` | owner | A reviewer's verdict counts over 7/30/90 days, matched by name part |
| `review_audits_search` | owner | Verdicts filtered by verdict, reviewer name, project and window (no notes) |
| `hours_deflations` | owner | Reviews where approved hours fell below claimed, biggest cut first |
| `verdict_daily` | owner | Verdicts per day, split by verdict |
| `pixels_flow` | owner | Pixels credited and debited per day (totals only) |
| `first_pass_backlog` | reviewer | Shipped projects awaiting a verdict, by kind and oldest age (your queue scope) |
| `project_review_summary` | reviewer | One project's verdict counts and latest verdict, no names or notes |

Owners satisfy every role gate, so they get all of the above.

Two resources mirror the first two tools for clients that browse resources
instead of calling tools, with the same payloads and audit logging:
`pixl://whoami` (matches `pixl_whoami`) and `pixl://stats` (matches
`pixl_stats`).

## Rules for adding a tool

1. Read-only by default. A write tool is owner-only, sets `write: true` (clients
   then prompt), requires a reason, previews first and applies only with a single-use confirm token the server signed, is
   capped per call and per day, and writes the same ledger and moderation-log
   rows as the dashboard. A write must reuse the dashboard's own helper or
   rule (own-order check, grant and payout rules, `logModAction`, `dmOrEmail`)
   instead of copying it; if the logic only lives inside a `'use server'` file,
   extract it to `lib/` first (this is why order claim/fulfil are not tools yet).
   No verdict or payout-approval tools, no SQL passthrough.
2. Lowest role that needs it. Reuse the dashboard's own visibility rules
   (`canReadReviewEvidence`, `openableQueueIds`, queue scope) rather than
   re-deriving them.
3. Default-deny fields: build the response from an explicit allowlist through
   `safeText` and friends. No legal names, birthdays, ages, addresses, emails,
   phones, OAuth ids, tokens, review notes or AI review text, **for any role,
   owners included**. The one deliberate exception is `player_slack_id`
   (owner-only, one player per call, never in search or list output).
4. Player-authored text is untrusted: say so in the tool description.
5. Audit targets are opaque ids only.
6. Add the tool to `tools.test.ts` (visibility per role and a dirty-row test).

## Using it

Mint a token on `/mcp`, then:

```bash
export PIXL_MCP_TOKEN="pxm_..."
claude mcp add --transport http pixl https://dash.pixl.hackclub.com/api/mcp \
  --header "Authorization: Bearer $PIXL_MCP_TOKEN"
```

The repo's `.mcp.json` already points at the endpoint and reads
`PIXL_MCP_TOKEN` from your environment.
