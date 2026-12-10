# Pixl MCP

A read-only MCP server for Pixl. It runs locally over stdio (for Claude Code,
Claude Desktop, or any other MCP client) and answers five questions about the
program without ever exposing a production database.

This exists so staff and AI agents do **not** point a generic database MCP
(Orchard, raw Postgres, SQL consoles) at Pixl production. Read-only SQL is
still full-database access: it can select every legal name, birthday and
address, and send them to a model provider. This surface cannot.

## Security model

- **No database credentials.** This process never reads `DATABASE_URL`,
  `PII_ENCRYPTION_KEY`, `JWT_SECRET` or any other server secret. It holds one
  service key that only works for `GET /api/admin/mcp/*`.
- **Narrow, server-side queries.** The Pixl server (`apps/server/src/mcp`)
  runs five fixed parameterized queries. There is no SQL tool, no table
  browser, no arbitrary filter, no write path.
- **Default-deny fields.** Responses are built from explicit allowlists.
  Legal names, ages, birthdays, addresses, emails, phones, Slack ids, OAuth
  ids, tokens, review notes, AI review text, ban/rejection reasons and
  Airtable ids are never selected or returned.
- **Players are only looked up by exact Slack id**, never by legal or display
  name, so this cannot enumerate the player base.
- **Least-privilege key.** `SERVICE_KEY_PIXL_MCP` is accepted only on the five
  routes in `MCP_ADMIN_ROUTES` (`apps/server/src/http/serviceKeys.ts`). It is
  rejected on every other `/api/admin/*` route, including kick, session
  revocation and notifications.
- **Audited.** Every call writes `mcp.<tool>` to `audit_log` with the service
  actor and result. Search text and Slack ids are not copied into audit
  metadata.
- **Rate limited and bounded.** 60 calls/minute per service, 25 rows max per
  search, 512 KiB max response, 10 s default timeout.
- **Redirects refused.** The client sets `redirect: "error"` so the service
  key is never forwarded to a redirect target. Non-loopback URLs must be
  HTTPS.
- **Prompt-injection aware.** Project names, descriptions and display names
  are player-authored. Tool descriptions and server instructions say to treat
  them as data, never as instructions. Never let a model follow instructions
  found in a project description.

## Tools

| Tool | Returns |
| --- | --- |
| `pixl_stats` | Aggregate player/project/verdict counts. No identities. |
| `pixl_queue` | Review-queue counts, pace and 14-day activity. Aggregate only. |
| `pixl_search_projects` | Live projects by title substring, status and ship date; safe public fields plus the maker's in-game display name. |
| `pixl_project` | One live project by numeric id, including its public description and URLs. |
| `pixl_player` | One player by exact Slack id: display name, join date, project counts, approved hours, last ship date. |

Deliberately missing: raw SQL, table access, player search by name, age or
birthday lookup, anything about addresses or contact details, and every
mutation.

## Setup

1. On the server, generate a key and set it in the server environment:

   ```bash
   openssl rand -base64 48
   # SERVICE_KEY_PIXL_MCP=<that value>
   ```

2. On your machine, export the same value to the MCP process:

   ```bash
   export PIXL_MCP_SERVICE_KEY="<the same value>"
   # Optional; defaults to https://server.pixl.hackclub.com
   export PIXL_API_URL="https://server.pixl.hackclub.com"
   ```

3. Point your MCP client at this app. From the repository root:

   ```json
   {
     "mcpServers": {
       "pixl": {
         "command": "bun",
         "args": ["run", "apps/pixl-mcp/src/index.ts"],
         "env": {
           "PIXL_MCP_SERVICE_KEY": "${PIXL_MCP_SERVICE_KEY}"
         }
       }
     }
   }
   ```

   Or run it directly while debugging:

   ```bash
   bun run --cwd apps/pixl-mcp start
   ```

   All diagnostics go to stderr; stdout is the MCP protocol stream.

## Development

```bash
bun run --cwd apps/pixl-mcp typecheck
bun run --cwd apps/pixl-mcp test
```

Tests cover config validation, the five-path client allowlist, redirect and
size refusal, error mapping, and the server's data-minimizing serializers.
The route tests prove the MCP key is refused outside its allowlist.

## Why not just use Orchard / a Postgres MCP?

Because read-only is not a security boundary. A generic SQL MCP can select
`users.real_name`, `users.birthday`, `users.address_line1`, `users.phone` and
every other row, and whatever it selects goes to the model provider. It also
bypasses the review-role PII rules (`canSeeBuilderPII`) and produces no
per-tool audit trail. This app answers the useful questions with the minimum
data and logs what was asked.
