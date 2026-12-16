> **Building an app on this platform?** Don't start here — run `bos init` to scaffold a child repo and work there, starting from the `everything-dev-app` skill. This file is guidance for developing the framework itself.

**Fresh checkouts:** run `pnpm run setup` before any substantial work (install + toolchain + hooks + generated types + verify, idempotent). Shipped framework code resolves from `dist` (ADR 0018), so test suites that import it need `pnpm run build` first on a cold checkout — CI builds before every test job for the same reason.

**Intent scope:** the managed skill-check block below applies to **frontend work only** (`ui/src`, TanStack surfaces). For framework, CLI, plugin-backend, or workflow work, skip `pnpm exec intent list` / `intent load` entirely — the installed set is TanStack-only and will not match.

<!-- intent-skills:start -->
## Skill Loading

Use the repository’s installed Intent. If it is unavailable, report the missing dependency instead of downloading a replacement.
Before editing files for a substantial task:
- Run `pnpm exec intent list` from the workspace root to see available local skills.
- If a listed skill matches the task, run `pnpm exec intent load <package>#<skill>` before changing files.
- Use the loaded `SKILL.md` guidance while making the change.
- Monorepos: when working across packages, run the skill check from the workspace root and prefer the local skill for the package being changed.
- Multiple matches: prefer the most specific local skill for the package or concern you are changing; load additional skills only when the task spans multiple packages or concerns.
<!-- intent-skills:end -->

# Agent Instructions

Operational guidance for AI agents working in **everything.dev** — the parent
platform repository. It holds the published framework packages (`everything-dev`,
`every-plugin`, `better-near-auth`), the universal runtime image, and the platform's
own app. It is **not** a generated child project.

This guide holds what an agent needs at hand: commands, rules and the places to
look. The reasoning lives in the book and the decision ledger, and this guide points
there instead of restating them.

- [The book](docs/book/README.md) — the manual: the model, authoring, running,
  publishing and trusting a composition.
- [The ADR ledger](docs/adr/README.md) — why the platform is the way it is.
- [Agent docs](docs/agents/) — operating rules: testing, coding standards, Effect
  patterns, the deploy flow, the composition map.
- [The documentation map](docs/README.md) — where every document lives and where new
  writing goes.

## Quick Reference

**Start an app:**

```bash
bos init        # Scaffold a child app from a published runtime (--extends/--domain/--overrides/--level/--no-interactive)
```

Never hand-write an app; hand-written apps have no sync baseline and `bos upgrade`
cannot update them cleanly. The two app shapes and the after-init extension
contract are decoded in the `everything-dev#init-upgrade` skill.

**Start Development:**

```bash
pnpm run setup   # One command from a fresh clone: install + prepare (self-healing toolchain + hooks) + generated types + a fast verify — idempotent, safe to re-run
pnpm run dev

# Pin individual service ports (only explicitly-passed flags persist — see ADR 0012)
bos dev --port 3100 --api-port 3101 --ui-port 3103 --auth-port 3102 --plugin-port-start 3110
```

A bare `pnpm install` skips lifecycle scripts (`ignoreScripts` in the workspace
config), so it does not run `prepare` — the first `pnpm run lint` then fails with
exactly the error `pnpm run setup` exists to prevent.

**Databases — PGlite only (ADR 0038/0044):** no docker-compose, no local Postgres.

- Each workspace persists to its own data dir (`pglite:.bos/db/<slug>` — `api/.bos/db/api`,
  `plugins/<id>/.bos/db/<slug>`, auth at `.bos/db/auth`), so concurrent projects never
  contend for a port. No `.env` is needed: `BETTER_AUTH_SECRET` is generated per run in dev.
- **One directory, one instance.** Two live PGlite instances never share a dir — they
  do not coordinate and silently corrupt committed data (issue #787). The driver refuses
  double-opens in-process and holds a cross-process lockfile on each data dir: a second
  process opening a held dir (e.g. a tool while `bos dev` runs) fails loud with the
  holder pid instead of corrupting it, and the lock is a kernel flock — a dead holder's
  lock is released by the OS, so the dir is immediately re-takable with no steal
  protocol (the formal model found the old hand-rolled steal's double-hold
  window; issue #1180) — PGlite itself takes no file lock on Node (upstream
  electric-sql/pglite#1106).
  `bos dev` preflight fails any same-dir composition, and the seed runner checks the
  shared PID registry. Stop the stack before pointing tools at its data dirs.
- **Production or a shared server:** write a real `postgres://` URL into `*_DATABASE_URL`
  in `.env`. A plugin's `*_DATABASE_URL` secret falls back to `API_DATABASE_URL` with
  `plugin_<slug>` schema isolation; auth keeps its own database.
- Boot migrations apply automatically. The `drizzle-kit` commands (`db:push`,
  `bos db studio`) do not take the migration lock and need a `postgres://` URL — their
  configs are static.
- Preflight migrates retired setups once: legacy `postgres://everythingdev:…` URLs,
  `.env` pins sharing the old `.bos/db` dir, and a scaffold-shaped `docker-compose.yml`
  (moved to `.bos/compose-retired/`).

**Dev/test isolation:** test suites load `.env.test` (generated by `bos dev`; every
`*_DATABASE_URL` maps to in-memory pglite) instead of `.env`. The regression env refuses
to run against dev data — override deliberately with `REGRESSION_ALLOW_DEV_DB=1`.

Bootstrap INFO logs (such as `[env] ... updated` port-drift lines) are hidden by
default; pass `--log-level info` (or set `BOS_LOG_LEVEL` / `DEBUG=1`). Warnings and
errors always print.

**Ports are allocated as one block (ADR 0012):** `--port N` → api `N+1`, auth `N+2`,
UI `N+3`, plugins `N+10+`, validated before anything spawns. A busy block moves and
says who holds the old one — drift is announced, never persisted, and restarts re-try
the preferred base, and `CORS_ORIGIN` in `.env.example` follows the resolved host port.
An explicitly pinned port that is occupied fails loudly instead of moving.
Test-spawned stacks never persist ports (`BOS_NO_PERSIST_PORTS=1`). A PID registry at
`~/.cache/everything-dev/pids.json` tracks running `bos dev` sessions.

```bash
bos ps                  # Tracked development processes (PID, role, ports, age)
bos kill                # SIGTERM the processes owned by the cwd (--all: every config dir; --signal SIGKILL: force)
bos status              # Project health check
bos config              # The resolved configuration
```

`bos kill` escalates SIGTERM → 5s → SIGKILL, reaps orphaned children of dead sessions,
and verifies the ports are actually free; new sessions adopt and reap orphans left by
dead same-project sessions at boot.

**Builds — the train is the build path:**

```bash
pnpm run build          # bos build — all workspaces (staleness-checked prerequisites first)
pnpm run build ui       # bos build ui — one target + fresh prerequisites
pnpm run deploy         # bos deploy — the deploy train
```

`pnpm run build <targets>` first gives every target's workspace dependencies fresh
dists, staleness-checked per member and cheap no-ops when fresh; failures are loud
(ADR 0022). Raw per-workspace builds (`cd ui && pnpm run build`) bypass the train and
are unsupported. Two resolution rules keep this safe (ADR 0018):

- **Bundler-configuration code resolves from source** — `every-plugin/build/ui` and
  `every-plugin/build/rspack` resolve `src` in every condition, so the config chain
  cannot go stale.
- **Shipped code resolves from dist** — runtime subpaths (`everything-dev/ui/auth`,
  `everything-dev/db`, …) resolve built dists, whose freshness the train guarantees.

**Dev overlays (`bos.dev.ts`):** authored config lives in `bos.app.ts` (published);
dev-only overrides live in `bos.dev.ts` — child-wins merged over the resolved config
when the environment is development, and never published. Each unit gets the pair.
The legacy `plugin.dev.ts` name is retired: dev servers and config factories fail loud
on it, and `bos upgrade` renames it (#920). The app root (the directory holding the
pair) is distinct from the pnpm workspace root — see ADR 0022 for the two-roots model.

**Sync and Publish:** `bos sync` was retired (#541) — syncing framework-owned files is
a phase of `bos upgrade`.

```bash
bos upgrade              # Check for new framework versions, update, then sync — TTY shows the plan first; --force skips it
bos upgrade --check      # Manual drift alarm: exit 1 when updates are available
bos lock                 # Freeze the resolved composition + sync baseline into bos.lock.json — commit it in an app repo; --check is the CI drift gate
bos clean                # Remove regenerable .bos state (logs, staging, caches) — --dry-run previews; never touches db, session, ports, deploy-state
bos manifest             # Show the resolved release manifest (--check adds the compat gate)
bos publish              # Re-publish the resolved config to FastKV (config-only; authored hand-edits merge over what's live)
bos deploy               # The deploy train (--smoke boots the pinned image against the published config before promoting)
```

**Publish → user:** what a deploy changes (hot UI bundles vs boot-frozen backends),
how the banner reaches open tabs, and every failure mode:
[the deploy flow](docs/agents/deploy-flow.md).

**One committed artifact (ADR 0047):** in an app repo, `bos.lock.json` beside
`bos.app.ts` is the only committed runtime state — the frozen composition (ADR 0042)
plus the sync baseline that `bos upgrade`'s conflict detection reads. Everything under
`.bos/` is local-only. The drift checks are `bos lock --check` (composition vs the
committed lock), `bos verify` (served bytes + attribution vs the pins —
[ADR 0046](docs/adr/0046-verification-spine.md)), and the sync conflict report (local
edits vs the template).

**Release manifest (ADR 0034):** an app records `release: "<framework-version>"` and
everything else derives from the resolved release manifest (the upgrade catalog, the
image ref, the sync source, the compat contract); the field absent means the latest via
`extends` — see [the book](docs/book/09-publishing.md). Three rules agents trip over:

- `ci.image` is removed — a deploy fails fast when an authored config sets it.
- Resolution is record-first: each release's full manifest is published once as its
  immutable `versions/<v>.json` record, so a pin whose record published resolves
  forever; a pin whose record never published fails loud (`bos upgrade` is the re-pin
  path). The offline `.bos/manifest.json` cache stands in only when a record read fails.
- Shared singletons are policed at every plane: each uploaded bundle's version manifest
  records the shared-singleton versions it embedded, the publish train refuses a build
  that disagrees with the release manifest, and the host raises
  `SharedSingletonSkewError` (mirrored by `bos mf check`'s UI gate).

## Architecture

This is the parent **Module Federation monorepo** for `everything.dev`. The host is in
this repository under `host/`. You may work across `/host`, `/ui`, `/api`, `/plugins`,
and `/packages`.

```
┌─────────────────────────────────────────────────────────┐
│                    Host (Server)                        │
│  - Hono.js + oRPC router                               │
│  - Runtime config loader (authored bos.app.ts)          │
│  - Module Federation host                               │
│  - every-plugin runtime                                │
└─────────────────────────────────────────────────────────┘
            ↓                ↓                ↓
┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐
│       UI         │ │  Auth Plugin     │ │  API + Plugins   │
│  - React 19      │ │  - every-plugin  │ │  - every-plugin  │
│  - TanStack      │ │  - Better-Auth   │ │  - oRPC contract │
│  - Module Fed.   │ │  - NEAR SIWN     │ │  - Effect svc    │
└──────────────────┘ └──────────────────┘ └──────────────────┘
```

The host loads UI and API at runtime from URLs in the authored config (`bos.app.ts`),
published to the FastKV registry by `bos publish`/`bos deploy`. In production today,
the host still boots one base `RuntimeConfig` snapshot at startup, but it can resolve
tenant-specific UI overrides per request while keeping the server core fixed. The
tenancy tiers (root, shared-host tenant, own-domain child, sandbox) are in
[the book](docs/book/01-the-model.md).

### Runtime Config

Authored configuration lives in `bos.app.ts` (committed); the resolved config
materializes at `.bos/bos.resolved-config.json` (gitignored). Usage patterns — the
`@/app` config helpers, `local:` ref semantics across `extends`, the tenant model and
fixed-core host rules — are in [common patterns](docs/agents/patterns.md) and
[the book](docs/book/12-tenancy-and-direction.md).

For full per-request host/plugin/auth/api swapping, see `docs/plans/` for design docs.

## Development Workflow

### Typical Session

1. `pnpm run dev` to start development
2. UI available at http://localhost:3003, API at http://localhost:3001, Auth at http://localhost:3002
3. Check `.bos/logs/` for process logs if issues occur
4. Use `bos kill` to clean up processes when done

**SSR:** dev sessions with local ui render through SSR — no flag needed;
`--no-ssr` opts a session out (web-only build + CSR shell); `--ssr` is a compat
no-op. Remote ui sessions keep the CSR shell (production does the same for
unpinned remotes) and say so in a startup notice.

**Seeding:** declare a `seed` block in `bos.app.ts` — `bos dev` seeds before services
spawn; production is explicit only (`bos seed --env production`). Detail:
[the seed phase](docs/seed-phase.md).

### Self-Deployed Development

Self-hosting without waiting for CI: publish your own config under your own NEAR
account while inheriting the base platform via `extends`. Guide:
[Self-deployed production](docs/self-deploy.md).

## Code Changes

### Making Changes

- **Host Changes**: Edit `host/src/` when changing runtime resolution, auth wiring, SSR, proxying, or plugin mounting
- **UI Changes**: Edit `ui/src/` files → hot reload automatically
- **Plugin Changes**: Edit `plugins/<id>/src/` files → the dev adopt picks the rebuilt generation up without a restart (ADR 0051): the host reloads the in-process plugin and swaps the serving router, and the dev session replaces the plugin child
- **API / Auth Changes**: Edit `api/src/` or the auth plugin's backend → adopted live like plugins (ADR 0051 amendment, #1032): the host's dev adopt reloads the app slot and swaps the api cell, the session middleware, and `/api/rpc/auth` + `/api/auth/*`. The MCP tool LIST stays boot-frozen until a restart (tool calls follow the serving generation)
- **Documentation Changes**: Edit `docs/book/` for concepts and `docs/adr/` for decisions; link by repository path (the docs reader resolves it); run `pnpm run docs:check`
- **CLI/Scaffolding Changes**: Edit `packages/everything-dev/` when changing init/dev/publish flows or child-project scaffolding
- **New Components**: Create in `ui/src/components/ui/`, export from `ui/src/components/index.ts`
- **New Routes**: Create a file in `ui/src/routes/`; TanStack Router auto-generates the tree
- **UI ownership** (ADR 0023): `ui/src` splits into the **authored surface** you own — routes, lib, components, and the scaffolded-once `router.tsx` (router policy: notFound/pending/error components, query timings via `createQueryClient`) and `app.ts` (the `@/app` surface) — and the **generated stubs** (`*.gen.*`, gitignored, regenerated by `bos dev`/`build`/`typecheck`): never edit those

### Framework-owned files and the upstream-change protocol (ADR 0032)

The files carrying the `FRAMEWORK-OWNED` header (build configs, lib plumbing,
`drizzle.config.ts`, workflows — the inventory lives in
`packages/everything-dev/src/services/scaffold/ownership.ts`) are reconciled from the
parent template by `bos upgrade`: the template wins on the next sync, local copies are
backed up under `.bos/sync-backup/`, and same-version upgrades never touch them.

This repository *is* the framework home: changes here land via PR + changeset and flow
outward to children through the same sync. When the work is a **bug**, a **missing
capability**, or a **pattern improvement**, follow
[change placement](docs/agents/change-placement.md) — its first rule is that
sync-owned files are a contribution channel, not a fence.

The database seam (`src/db/**`) and each plugin's request-context schema
(`src/lib/context.ts`) are NOT framework-owned — they are scaffolded-once app surface,
free to swap (ADR 0033).

### Style Requirements

- Use semantic Tailwind classes: `bg-background`, `text-foreground`, `text-muted-foreground`
- No hardcoded colors like `bg-blue-600`
- No code comments in implementation
- Component file naming: lowercase kebab-case (`data-table.tsx`, `user-profile.tsx`)
- File/directory naming: kebab-case for all files and directories
- Follow existing patterns in neighboring files

Review-time rules — the write-once goal, type-safety patterns, the workaround protocol,
and the comment `KEEP`/`TODO` conventions — are in
[the coding standards](docs/agents/coding-standards.md).

### Adding API Endpoints

App-level routes live in the slim `api/` plugin shell; feature routes live in their
plugins. For the api shell:

1. Define in `api/src/contract.ts` — the oRPC route definitions and Zod schemas
2. Implement in `api/src/index.ts` — the `createPlugin` router
3. Use in UI via `apiClient` from `useApiClient()` in `@/app`

**Handler convention (required for new routes):** Effect-native `.effect(function* ...)`
generators — services via `yield* Tag`, auth failures via `return yield* Effect.fail(errors.UNAUTHORIZED(...))`;
follow `plugins/_template/src/index.ts`. Streaming routes use async generators. The
prohibition on plain `.handler(async)` routes is lint-enforced (`pnpm run lint:handlers`,
ADR 0077).

### Plugin Architecture

Business logic is organized into independent plugins loaded via Module Federation. A
plugin entry in the authored config can be **remote-only** (no `development: local:…`
key) — the host/API consume it via `pluginsClient` and HTTP, and types resolve from the
deployed manifest. Plugin source does not need to live in this repo.

- **`api/`** — Slim API shell: app-level routes + the DB layer
- **`plugins/registry/`** — Registry/discovery, FastKV app metadata (local in dev)
- **`plugins/_template/`** — Scaffold for creating new plugins
- **`plugins/auth/`** — Local auth plugin (Better-Auth, NEAR SIWN, organizations, API keys, passkeys)
- **`plugins/proposals/`** — Proposal lifecycle (local)
- **`plugins/votes/`** — Voting feed (local)
- **`plugins/ai/`** — OpenAI-compatible chat (local)
- **`plugins/docs/`** — Publishes the repository's markdown at `/docs`
- **`plugins/agent-connect/`** — Agent accounts on NEAR Intents

Each plugin is self-contained with its own:

- `contract.ts` — oRPC route definitions and Zod schemas
- `index.ts` — `createPlugin` with variables, secrets, context, router
- build and dev scripts (`every-plugin build` / `every-plugin dev`) — no bundler config;
  the framework composes the standard rspack stack from `package.json` (ADR 0002), and
  builds run through the `every-plugin` CLI (ADR 0003)

**Scoped resources, service tags, `buildScoped`, `servicesTag`:** the shapes live in
[common patterns](docs/agents/patterns.md#scoped-resources-in-plugins) and
[Effect patterns](docs/agents/effect-patterns.md).

### Plugin Client (pluginsClient)

The API plugin receives typed entries for all other plugins via
`createPlugin.withPlugins<PluginsClient>()` — each entry carries `{ client, router }` (a
client factory plus the raw implemented router for cross-plugin merging), enabling
in-process composition without HTTP roundtrips.

**Two-phase loading**: the host loads non-API plugins first (Phase 1), creates a
`pluginsClient` map, then loads the API with that map injected (Phase 2). The host is
generic — no plugin-specific code.

**Generated types**: `api/src/lib/plugins-types.gen.ts`, `api/src/lib/auth-types.gen.ts`,
`ui/src/lib/api-types.gen.ts`, and `ui/src/lib/auth-types.gen.ts` are generated by
`bos types gen` from the authored config. The same run emits the **composition map** —
`.bos/generated/composition-map.json` + `ui/src/lib/composition-map.gen.ts` (the composition
inventory: ui sources, backends with remote versions + contract hashes, mounts, owned
routes, shadowed claims). These files are gitignored and regenerated by `bos typecheck`
(which generates first), `bos dev`, `bos build`, and `bos plugin add`/`bos plugin remove`
— `pnpm run typecheck` is self-sufficient. Route/service ownership questions ("who owns
`/settings`?", "which auth-plugin version is composing?") are answered from
[the composition map](docs/agents/composition-map.md) — never by grepping `node_modules`.

Plugin types resolve in two ways: `local:plugins/<name>` reads `src/contract.ts` from
disk; a remote URL fetches the bundled types from the deployed plugin manifest. If you
hand-edit the authored config, run `bos types gen` or restart `bos dev`.

**Contract declarations** (the per-plugin `types/contract.d.ts` published in
`plugin.manifest.json`) are regenerated by `every-plugin build`/`deploy`/`dev` whenever
`src/contract.ts` is newer than the emitted file (patched TS 7 binary, explicit flags,
no config file); `every-plugin types` forces it. There is no `tsconfig.contract.json`.

## Parent vs Child

This repo is the parent platform, not a generated child project.

- Prefer changing `host/` and `packages/everything-dev/` when the request is about runtime resolution, domain routing, config loading, CLI behavior, or scaffolding.
- Prefer changing child project repos when the request is about project-specific content, shell navigation, or app-specific plugin composition.
- Do not assume the host is remote-only or out of tree; that is true for many child repos, not for this one.

## Changesets

**When to add a changeset:**

- Any user-facing change (features, fixes, deprecations) to the publishable framework packages (`packages/*`)
- Breaking changes
- Skip for: docs-only changes, internal refactors, test-only changes

**Release-capture rule (#572):** a changeset written against `everything-dev` means "cut
a release including everything merged so far" — it is the release lever, not a
per-package changelog entry. Small changes ride continuous deploys and are swept up by
the next release. Private workspaces (`host`, `ui`, `api`, `plugins/*`) are
changesets-ignored and never version; a CI guard (`scripts/changeset-guard.mjs`) rejects
changesets naming only private workspaces.

**Children have no changesets.** `bos init` scaffolds no `.changeset/` and no
`version`/`release` scripts, and child package versions feed nothing mechanically — the
deploy pipeline is content-addressed end to end.

**Create changeset:**

```bash
pnpm run changeset
# Follow prompts to select packages and describe changes
```

The release flow — the version-PR-is-the-lever rule (#575), the train's leg order,
prerelease mode, image-tag policy, smoke-before-promote, and the child-deploy flow —
is [the release train](docs/agents/release-train.md).

## Testing & Quality

**Local hooks (T0):** `pnpm run setup` installs lefthook — Biome checks staged files on
commit; `typecheck`, `lint:effect`, and the budget ratchets run on push. Bypass deliberately
with `LEFTHOOK=0 git push`; CI still gates the PR.

**Test tiers:** the full regression matrix runs only where a decision is made — in the
deploy train's release gate and nightly on the main tip — never per-PR. See the tier
table in [the testing doctrine](docs/agents/testing.md).

**Before committing:**

```bash
pnpm run test        # the vital plane: ui + api + framework unit slices, in parallel (pnpm run test:all adds host e2e and the slow tails; plugin suites and tests/regression run through their own scripts)
pnpm run typecheck   # Type check all packages (TS 7 native; regenerates types first)
pnpm run lint        # Biome format/style + Effect rules (lint:effect) + the comment/handler/context budget ratchets
```

Host tests specifically use vitest via the workspace script:

```bash
pnpm --filter host test    # NODE_ENV=production vitest run
```

Always use `pnpm run test` / `pnpm --filter host test` — never a bare `vitest` without
the workspace's NODE_ENV pin. When to write a test, which layer, and the test value
rules (no tautology tests; prefer browser specs for user-observable behavior): [the
testing doctrine](docs/agents/testing.md).

## Effect DevTools

The repo standardizes on the Effect v4 dev toolchain — TypeScript 7 (native) with the
patched tsc/Oxlint Effect diagnostics, the lint chain (`lint:effect` rules that are
**errors** must be fixed in code, not suppressed), the toolchain gate, checker
lockstep, and the TS 7 tsconfig rules. Detail: [the Effect + TS 7
toolchain](docs/agents/effect-toolchain.md) — including the vendored Effect source
under `repos/effect` (read-only reference, fetched on demand with `pnpm run effect:repo`). When
adding Effect code, follow the enforced conventions: `Context.Service<TagName, Shape>()`
tags; `return yield* new SomeTaggedError({...})` for definitive failure exits inside
`Effect.gen`; `Effect.fail` is reserved for plain/untagged errors.

## Common Patterns

The load-bearing code shapes — the UI auth gate and the single `authClient()`,
server-side auth in handlers (`createAuthMiddleware`), the API client and query-option
factories, app-name resolution, gasless writes (session gas keys first, relayer
fallback), and custody publish — live in [common patterns](docs/agents/patterns.md).

## Security

The posture: catalog-pinned shared singletons, Renovate with `minimumReleaseAge`,
`--ignore-scripts` everywhere, SHA-pinned workflows; the reporting channel is
[SECURITY.md](SECURITY.md). Operational detail — supply-chain incident response,
workflow hygiene rules — is [security operations](docs/agents/security-ops.md).

## Troubleshooting

`bos status` first; then [troubleshooting](docs/agents/troubleshooting.md) — process
starts, Module Federation failures (`bos mf check`), database issues, and the browser
regression-test conventions (`waitUntil: "commit"`, `data-testid` naming).

## Environment

- `bos.app.ts` — the authored runtime configuration (committed)
- `.env` — optional. Secrets only (see `.env.example`); the zero-config defaults need none.

Key ports: 3003 — UI dev server, 3001 — API dev server.

## Agent communication surface

The host exposes several surfaces for programmatic agent access:

| Surface | Endpoint | Auth | Use |
|---------|----------|------|-----|
| MCP | `POST /api/mcp` | `x-api-key` header or session cookie | MCP clients — auto-generated tools from the OpenAPI spec, stateless Streamable HTTP transport |
| REST/OpenAPI | `GET/POST/... /api/{path}` | `x-api-key` header or session cookie | Standard REST; Scalar docs at `GET /api`, spec at `GET /api/spec.json` |
| oRPC RPC | `POST /api/rpc/{procedure}` | `x-api-key` header or session cookie | Typed JSON-RPC for all API procedures |
| Plugin RPC | `POST /api/rpc/{plugin}/{procedure}` | `x-api-key` header or session cookie | Per-plugin RPC (e.g. `/api/rpc/auth/getSession`) |
| MCP discovery | `GET /.well-known/mcp.json` | None | JSON descriptor with server name, endpoint, and auth scheme — plus a catalog summary (tool count + estimated `tools/list` size in tokens; names stay behind auth) |

Every surface — including MCP `tools/list` — requires a session or API key; anonymous
requests get `401`. Authenticate with `x-api-key: api_...` (create at **Settings → API
Keys** after SIWN sign-in, or `bos login`); on any refusal load the
`everything-dev#talk-to-the-app` skill. MCP tools derive from the composed router and
follow the serving generation (#1141); the server also registers `catalog_search`
(ADR 0076) — ranked, paged tool search with token-size estimates, so agents budget
discovery instead of pulling every schema. URL-served entry points (`/llms.txt`,
`/skill.md`, `/.well-known/mcp.json`, `/docs`, `/api/spec.json`) are tabled in
[the book's reference](docs/book/14-reference.md).

## Agent skills

Skills live in two places: `.agents/skills/` (the installed set, tracked by
`skills-lock.json`, plus the repo-authored `everything-dev-app` and `fastkv-registry`)
and `packages/*/skills/` (the task walkthroughs published at `/skills` and indexed by
the TanStack Intent table at the top of this file).

- **Issue tracker** — issues live on GitHub. The conventions, the spawn gate to run
  before starting work on an issue, and the wayfinding operations are in
  [the issue tracker doc](docs/agents/issue-tracker.md).
- **Triage labels** — five canonical roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`): [triage labels](docs/agents/triage-labels.md).
- **Domain docs** — `GLOSSARY.md` for vocabulary, `docs/adr/` for decisions, `docs/plans/` for plans: [domain docs](docs/agents/domain.md).
- **Workflow skills** — the Matt Pocock set (`.agents/skills/`): `/grill-with-docs`, `/implement`, `/code-review`, `/tdd`, `/diagnosing-bugs`, `/wayfinder`, `/improve` (writes plans under `docs/plans/`), and `/everything-dev-app` for orientation in child repos. The flow map is in `.agents/skills/ask-matt/SKILL.md`. Run `/setup-matt-pocock-skills` before first use.
- **Design & motion skills** — the Emil Kowalski set: `/emil-design-eng` (umbrella), `/mobile-native`, `/apple-design`, `/animate`, `/find-animation-opportunities`, `/improve-animations`, `/review-animations`, `/pick-ui-library` (explicit invocation only), `/ask-sonner`, `/animation-performance`, `/animation-vocabulary`, `/break-ui`. Note: this repo's own `/prototype` skill (build a throwaway prototype to answer a design question) takes precedence over Emil's same-named skill; Emil's `animate-expo` and `write-swift` are deliberately not installed.

## Shell working directory

The agent shell persists its cwd — it stays at the repo root. Use **relative paths** and
omit the workdir parameter; the absolute repo path is long enough that re-typing it per
call invites transcription errors.
