<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->

# Pixl

Pixl is a Hack Club YSWS: a Godot multiplayer game plus the web/server/bot stack that runs the program. It holds thousands of teenagers' PII. Treat auth, uploads, payouts, and moderation as security-sensitive, audit every mutation, and never trust client input.

## Layout and boundaries

- `apps/server` - game and player-dashboard API. Express 4 + `ws` + Postgres (postgres.js behind `src/db/pgCompat.ts`), entry `src/index.ts`. Dev runs `tsx watch`; production runs `node dist/index.js` (the Docker runtime is Node). Bun is the tooling/package manager, not the server runtime.
- `apps/pixl-dashboard` - player-facing Next.js 16 app on port 4901. Has no database; reads and writes go through `apps/server`.
- `apps/internal-dashboard` - staff Next.js 16 app on port 4900. Talks to Postgres directly and to `apps/server` for admin APIs.
- `apps/pixorpheus` - Pixo Slack bot. Bun ESM, Bolt v4, no build step. Slack uses Socket Mode; its HTTP server only serves in-cluster `/api/external/*`, webhooks, and health checks.
- `apps/game` - Godot 4 client. Not a Bun app; open it in the Godot editor.
- `packages/{config,theme,docs-engine,map-sync}` - build-time generators, not runtime imports. Exception: `pixl-dashboard` imports `@pixl/docs-engine` at runtime.
- `apps/landing`, `apps/web-shell`, `apps/dashboard`, and `apps/pixo-dm` are leftover folders with no app code (only `node_modules`/build leftovers). Root `CLAUDE.md`, `DEVELOPER.md`, and `CONTRIBUTING.md` still describe the pre-rename layout (including obsolete commands like `bun run landing`); trust this file, `package.json`, and the code.

## Commands

Run from the repo root. Use Bun, not npm/yarn/pnpm.

```bash
bun install
bun run dev                  # all dev servers; Pixo needs Slack env
bun run pixl-dashboard       # port 4901
bun run internal-dashboard   # port 4900
bun run build

bun run --cwd apps/server dev
bun run --cwd apps/server build
bun run --cwd apps/server test
bunx tsc --noEmit -p apps/server        # CI typechecks the server this way

bun run --cwd apps/internal-dashboard typecheck
bun run --cwd apps/internal-dashboard test
bun run --cwd apps/internal-dashboard build   # CI builds this app too
bun run --cwd apps/pixl-dashboard typecheck
bun run --cwd apps/pixl-dashboard test
bun run --cwd apps/pixorpheus typecheck
bun run --cwd apps/pixorpheus test
bun run --cwd apps/pixorpheus start
```

- Single test: from the app directory, `bun test path/to/file.test.ts`; add `-t "name"` to filter.
- `*.db.test.ts` need a disposable Postgres in `PIXL_TEST_DATABASE_URL`; CI supplies `postgres:16`. Without it, some DB suites fail and some skip. Never point this at a real database.
- CI (`.github/workflows/ci.yml`) typechecks all four apps, tests all four, builds `internal-dashboard`, verifies standalone lockfiles, and runs osv-scanner. There are no root `test`, `typecheck`, or lint scripts; use the per-app commands above.
- `apps/server`, `apps/internal-dashboard`, and `apps/pixorpheus` each have their own `bun.lock` used by Docker `--frozen-lockfile`. After changing one app's dependencies, update that lockfile too: copy `package.json` + `bun.lock` to a temp dir, `bun install`, verify `--frozen-lockfile`, copy `bun.lock` back. Updating only the root lock ships stale versions.

## Generated files (never hand-edit)

```bash
bun run config:sync     # packages/config/pixl.json -> server/pixorpheus config.generated.ts, both dashboards app/_generated/config.ts, apps/game/pixl.json
bun run theme:sync      # packages/theme/palette.json -> apps/game/theme.json + marked blocks in pixl-dashboard/app/globals.css
bun run docs:build      # docs/*.md -> pixl-dashboard/public/docs/<slug>/og.png
bun run previews:build  # OG cards for hand-authored pixl-dashboard pages
bun run map:sync        # apps/game/assets/map -> internal-dashboard/public/map
bun run npcs:bake       # DB npcs table -> apps/game/npcs.json (needs DATABASE_URL)
```

`packages/config/pixl.json` is the source for launch dates, canonical URLs, economy rates, and doc `{{tokens}}`. After editing it run `config:sync` and usually `docs:build` (unknown tokens fail the build). Re-bake world maps before `map:sync`. Do not hardcode these values in an app.

## Security invariants

- Server is deny-by-default: every non-admin route needs `Authorization: Bearer` unless listed in `apps/server/src/http/publicRoutes.ts`. Identity comes only from `req.session`; `?token=` is rejected.
- Browser origins are exactly `config.urls.site/play/dash` (`src/http/origins.ts`); the WebSocket upgrade only accepts the play origin. No localhost or env bypass; do not reintroduce `ALLOW_*` flags.
- `/api/admin/*` only accepts per-caller `x-pixl-service-key`; there is no shared admin key.
- Validate every write with zod (`src/http/validate.ts`) and audit every mutation (`src/audit.ts`). Never put tokens, secrets, or decrypted PII in audit metadata.
- Uploads must pass magic-byte checks (PNG/JPEG/WebP only) before reaching `sharp`. Never trust MIME type or filename.
- Staff MCP (`apps/internal-dashboard/lib/mcp`, route `/api/mcp`): read-only, role-gated, non-PII for every role including owners. Auth is a personal `pxm_` bearer token minted on `/mcp` (SHA-256 stored, migration 0249); a token carries no power of its own, the owner's role is re-resolved on every call. Writes exist only as explicit, capped, owner-only tools with a single-use confirm token (`pixels_adjust`, `player_notify`, `ban_player`, `ban_lift`); do not add verdict/payout tools, SQL, legal-name search or PII fields (legal name, birthday, address, email, phone), and register each tool with the lowest role that needs it.
- Internal dashboard: staff mutations and staff API routes go through `lib/guard.ts` (`guardedAction`, `guardedRoute`; pages use `requirePage`). A test fails any unguarded `'use server'` export. Owner access comes only from `ADMIN_SLACK_IDS`; never add an in-app way to grant it.
- Pixl dashboard: mutations are Server Actions through `lib/guarded-action.ts` (zod validation, exactly one server endpoint). The image-upload route is the exception and enforces its own session/Origin/type/size checks. Server Components read through `lib/server-api.ts`.
- The game and Pixl Dashboard share no session: the game only opens plain allowlisted URLs from `apps/game/scripts/web_pages.gd`. No token handoff, localStorage, or postMessage.
- PII is encrypted with `PII_ENCRYPTION_KEY` (same 64-hex value in server and internal dashboard). `JWT_SECRET` must match server and pixl-dashboard; the internal dashboard uses its own `SESSION_SECRET` (at least 32 chars).
- Read `docs/superpowers/specs/2026-10-11-hardened-relaunch-design.md` before changing auth or guards; it explains why these constraints exist.

## Database

- Migrations are sequentially numbered raw SQL files in `apps/server/drizzle/`. Check the current highest number immediately before adding one; concurrent PRs have collided. Never renumber or edit an applied migration.
- Runtime queries use `src/db/pgCompat.ts`. There is no `apps/server/src/db/schema.ts`, so `drizzle-kit generate` is not a working path despite `drizzle.config.ts`; treat the SQL files as the source of truth, not the drizzle journal.
- Do not run migrations against production unless explicitly asked.

## Next.js and frontend

- Both dashboards use Next.js 16, React 19, and Tailwind 4. Training data is stale: read the relevant guide under the app's `node_modules/next/dist/docs/` before writing code. Middleware is `proxy.ts`.
- `next dev` maintains the app-level `AGENTS.md` blocks; keep them committed.
- Pixl dashboard: landing code is in `app/_landing` with five locales (`en`, `fr`, `es`, `pt`, `hi`). Arrays referenced by position across dictionaries and components must stay index-aligned. Signed-in pages are the `(shell)` route group. CSP is per-request in `proxy.ts`; allowed image hosts live in `lib/cdn-hosts.ts`.
- Internal dashboard: role rules are pure functions in `lib/roles.ts`; access resolution and audit live in `lib/guard.ts` and `lib/audit.ts`.

## Godot and docs

- Do not `bun install` or `bun run` anything in `apps/game`. The web export is served by `serve.ts`. To re-bake world maps: `cd apps/game && godot --script scripts/tools/bake_world_map_cli.gd` (needs a real display), then `bun run map:sync`.
- Player docs are `docs/<order>-<slug>.md`, rendered by pixl-dashboard through `@pixl/docs-engine`. `docs/superpowers/{specs,plans}` are design history, not player docs.

## Conventions

- Prefer Bun for new tooling, but do not rewrite the server's existing `tsx`/`node`/`drizzle-kit` scripts unprompted.
- Recent commit subjects usually start with an area prefix (`Queue: ...`, `Orders: ...`); match that style.
