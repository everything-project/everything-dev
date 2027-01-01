---
name: cli-reference
description: Quick reference for all bos CLI commands — flags, options, environment settings, and links to detailed guidance in related skills. Use when any bos command comes up or the user needs a CLI overview.
metadata:
  sources: "packages/everything-dev/src/contract.ts,packages/everything-dev/src/cli.ts,packages/everything-dev/src/cli/flags.ts,packages/everything-dev/src/services/hosting/fly.ts"
---

> **Config form:** the authored config is `bos.app.ts` (canonical, preferred when both exist). A legacy `bos.config.json` is still supported for older children. Where this doc says `bos.config.json` for the *local authored file*, read "the authored config". The published artifact on FastKV keeps the key name `bos.config.json`.

# CLI Command Reference

The `bos` commands, front door first. The full list — five loop commands,
everything else under **Advanced** — is `bos --help`.

## The loop — five commands

| | |
|---|---|
| `bos init` | spawn — scaffold a project that extends a published runtime |
| `bos plugin add <key>` | compose — a plugin joins; types regenerate, the delta prints |
| `bos dev` | run — the app serves locally |
| `bos check` | gate — install drift, lock, manifest, federation, routes |
| `bos deploy` | ship — build, publish, and deploy |

`bos check` is what a harness-owned agent loop runs after every change.

## Development

### `bos dev`

Start a development session. Runs host, API, auth, and UI processes with hot reload.

**Flags:** `--host <local|remote>` `--ui <local|remote>` `--api <local|remote>` `--auth <local|remote>` `--remote-plugins <ids>` `--proxy` `--ssr` / `--no-ssr` `--port <n>`

```bash
bos dev                   # full local (all services)
bos dev --api remote      # UI-only mode, use remote API
bos dev --ui remote       # API-only mode, use remote UI
bos dev --proxy           # local host proxies to remote API/UI
bos dev --remote-plugins auth --remote-plugins registry  # force specific plugins remote (repeatable flag)
```

A ui-local session renders through SSR without a flag (plan 078). `--no-ssr` opts out to a web-only build + CSR shell (`--ssr` is a compat no-op); remote ui sessions keep the CSR shell — production renders unpinned remotes client-side too.

→ [`dev-workflow`](.) for ports, the service-descriptor architecture, hot reload, debugging.

### `bos start`

Start the production host. Loads the authored config (`bos.app.ts`), wires MF remotes, serves SSR.

**Flags:** `--env <production|staging>` `--port <n>` `--account <id>` `--domain <domain>`

```bash
bos start                          # production, auto-detects env
bos start --env staging            # staging mode
bos start --account myapp.near     # tenant override
```

→ [`dev-workflow`](.) skill for production topology and [`super-app`](.) for tenant overrides.

### `bos build`

Build all workspace packages (or a subset) for production.

**Flags:** `--packages <list|all|local>` `--force`

```bash
bos build                       # build all workspaces
bos build --packages ui,api     # build specific packages (csv)
bos build --packages local      # build only workspaces whose development starts with local:
bos build --force               # rebuild even if up-to-date
```

`--packages` accepts a comma-separated key list, `all` (default), or `local`. `local` selects only entries whose `development` field starts with `local:`, so the build set auto-tracks whatever apps and plugins live in this repo. CI deploy invokes `bos deploy --packages local` instead of a hand-maintained CSV. (`--deploy` is retired on build — `bos deploy` runs the full train.)

→ [`publish-sync`](.) skill for full deploy+publish workflow.

### `bos config`

Print the loaded configuration (plain or fully resolved).

**Flags:** `--full`

```bash
bos config        # print the authored config with env overrides applied
bos config --full # print fully resolved config (extends + deep merge)
```

→ [`extends-config`](.) skill for deep merge semantics and resolved config lifecycle.

## The gate

### `bos check`

Run every local gate in one pass — install (package-surface drift), lock
(composition freeze), manifest (release compat), mf (federation + facade
capability pins) — one report, exit 1 on any red. This is the command a
harness-owned agent loop runs after every change.

**Flags:** `--json`

```bash
bos check        # one report, exit 1 on any red
```

Serving parity is `bos compose status`; served bytes are `bos check --leg pins`.

→ [`publish-sync`](.) skill for the lockfile and the verification spine.

## Lifecycle

### `bos init`

Create a minimal app that extends a published runtime. No prompts, no identity: the authored descriptor is delta-only (name, extends, release) and the app inherits everything else until you claim it.

**Flags:** `--extends <ref>` `--directory <dir>` (also the positional, and the app name) `--no-install` `--json`

```bash
bos init                                # delta-only bos.app.ts + scaffolding, then install
bos init my-app                         # positional = directory (and the app name)
bos init --extends bos://account/gateway my-app   # from a specific parent
bos init --no-install --json            # machine-readable result + timings
```

Identity is deferred: `bos login` stamps `account` into the authored config; the first `bos deploy` derives the domain from it. Workspaces come from `bos imports add`.
→ [`init-upgrade`](.) skill for catalog strategy, snapshot conflict gates, and upgrade+publish flow.

### `bos imports add`

Own workspaces locally — the one extension verb. Each named workspace (defaults: **ui** and **api**) copies the upstream subtree, three-way merges with snapshot-baselined classification, **claims** it in the authored config (`app.<ws>.development: local:<ws>`), registers the workspace glob, brings the root scaffold files only-if-absent (biome, tsconfig base, AGENTS.md, CI templates), and extends the root scripts. Sources: a GitHub repo, a local directory, a `bos://` published runtime, or (default) the authored config's extends chain. Chain-resolved sources walk outward to the nearest ancestor **above** the authored config declaring the workspace (a local claim does not shadow it); when the ancestor publishes source archives (`publish.sourcePublish`, ADR 0030) the import byte-sources from the pinned, SRI-verified archive and falls back to the chain's `repository` only when no archive exists. Diverging migration chains are reconciled — applied local entries kept verbatim, colliding upstream migrations renumbered and appended, journal rebuilt. Unresolvable conflicts hold the chain and gate the run (exit 1) unless `--yes` or an interactive confirmation. One install + one types pass covers the whole run.

**Flags:** positional `workspaces…` (variadic; defaults `ui api`) `--from <bos://<account>/<gateway> | owner/repo[@ref] | url | dir>` `--yes` `--dry-run` `--no-install` `--json`

```bash
bos imports add                                           # own ui + api through the extends chain
bos imports add ui --dry-run                              # preview the conflict report
bos imports add plugins/auth --from bos://base.near/base  # chain of a published runtime
bos imports add ui --from everything-project/everything-dev@v2.1.0 --yes
bos imports add plugins/auth --from ./local-checkout --dry-run
```

→ [`init-upgrade`](.) skill for source resolution, classification buckets, migration-chain reconciliation, route deltas, and the `.bos/import-report.md` report.


## Publishing

### `bos publish`

Config-only republish of the resolved config to the FastKV on-chain registry — no build, no host legs (the hotfix/rollback path). The full train is `bos deploy`.

**Flags:** `--dry-run` `--network <mainnet|testnet>` `--env <production|staging>`

```bash
bos publish                          # republish the current authored config
bos publish --dry-run                # preview what would be published
bos publish --network testnet        # publish to testnet registry
bos publish                          # after `bos login`: gasless relayed delegate write — no local key needed
```

(`--deploy` and `--packages` are retired here — `bos deploy` runs the full train; its execution tier derives from the authored config.)

→ [`publish-sync`](.) skill for config sections, SRI integrity, rollback, and FastKV troubleshooting.

### `bos check --leg composition` (was `bos check --leg composition`)

Verify Module Federation runtime compatibility across the published host + plugin config. Fetches every `<remote>/mf-manifest.json`, asserts `metaData.pluginVersion` matches the host, and confirms each plugin provides the shared dependencies the host requires at compatible versions.

```bash
bos check --leg composition     # exits 0 if compatible, 1 with diagnostic output if not
```

Use after redeploying any plugin to verify federation reachability before the next deploy. CI runs this via `bos check`; do not disable the gate. When it fails, redeploy the lagging plugin via `cd plugins/<key> && pnpm run deploy && bos deploy --packages local`.

→ [`publish-sync`](.) skill for the federation-compat failure mode and the recovery workflow.

### `bos deploy`

The one deploy command: preflight → build → upload → publish config, plus the host legs the authored config asks for.

**Flags:** `--env <production|staging>` `--no-build` `--dry-run` `--network <mainnet|testnet>` `--service <name>` `--packages <list|all|local>` `--smoke` `--require-smoke` `--image-digest <sha256:…>` `--force-railway` `--full-upload` `--force-build`

```bash
bos deploy                              # the full train, tiered by the authored config
bos deploy --packages local             # build/upload only this repo's local workspaces
bos deploy --no-build                   # republish the current dists, skip the build train
bos deploy --service my-railway         # override the Railway service (makes the deploy self-deploy)
```

**Tiers (#1735):** with `ci.railway.service` (or an owned runtime image — a Dockerfile at the config root or `BOS_IMAGE`) the train is **self-deploy**: after the publish it runs the runtime-image leg, the optional smoke gate, and the Railway redeploy. Without one it is **hosted**: the train ends at the publish, the platform's shared host serves the config, and no `RAILWAY_TOKEN` is needed. `--service` names a service and opts into the self-deploy legs.

**Image legs** (image / smoke / railway) report per-leg outcomes (✓ ok / – skipped / ✗ failed) and are tier-aware (ADR 0020/0021): a runtime that owns its image is "root" and must pin a digest before Railway; a runtime inheriting the universal image is "child" — its image ref derives from the platform release manifest (`release:` pin, ADR 0034): the Railway leg repoints the service source to the pinned ref and redeploys (`railway service source connect --image <ref:tag>`, then `redeploy --from-source`), float children without a resolved manifest redeploy without a digest, and `ci.image` in an authored config fails the deploy with a migration pointer. The deploy exits 0 whenever the config publishes and no leg failed. The platform release manifest (ADR 0034) rides the FastKV publish as a third `registryEntries` key — **release legs only** (a production build deploy whose framework version moved past the published pointer; config-only publishes, staging, and non-release deploys write no manifest keys), and the pointer read that classifies the leg is a hard fail that publishes nothing — never a skipped manifest leg.

→ [`publish-sync`](.) skill and [`super-app`](.) for tenant-aware deploy considerations.

### `bos login` / `bos logout`

Establish publish/CLI identity without a seed phrase or private key. `bos login` opens a browser (one approval), and that single approval mints the **scoped publish delegate** (a deploy key: `bundles:write` plus the publish-scoped signing credential for the config's account/gateway), binds the account, persists the delegate in `.bos/session.json` (gitignored), and registers the OutLayer custody wallet — the agent-owned publish identity. `bos deploy` signs the config publish with the delegate and the relayer sponsors the gas — no keychain, no env vars. The same session also grants API access (`x-api-key` on `/api/*`, `/api/rpc/*`, `/api/mcp`); headless/CI signs with the same delegate (printed once as `BOS_STORAGE_API_KEY=…`), no alternative credential path exists.

**Flags (login):** `--site <url>` (override the login site; defaults to the extends chain's root)

```bash
bos login          # browser approval → scoped publish delegate + custody wallet in .bos/session.json
bos logout         # revoke the API key (best-effort) + delete the session handle
```

Local-key escape hatches exist only as ADR 0079's hidden self tier — not a user-facing path.

Sessions/keys expire (90 days by default); re-login is non-destructive; a failed key leg exits 1. → [`talk-to-the-app`](.) skill for the authentication model and MCP access.

### `bos secrets set` / `list` / `remove`

The deploy console's secrets vault — sealed runtime secrets keyed by `(account, gateway, name)`, sealed at rest with the proven sealed-box cipher under a per-runtime KEK (HKDF of the platform root secret, runtime-scoped salt). Values are never echoed back — `list` shows names + set/missing status against the declared config only.

**Flags:** `<name>` (positional) `--value <val>` (omit: hidden TTY prompt) `--site <url>` (override vault site) · remove: `--yes` (skip confirmation)

```bash
bos secrets set AI_API_KEY      # hidden prompt → sealed into the vault
bos secrets set AI_API_KEY --value sk-...   # non-interactive
bos secrets list                # names + set/missing/undeclared, never values
bos secrets remove AI_API_KEY   # confirmation prompt (skip with --yes)
```

The vault is per-deployment: rows go to whichever deployment answers at the credential's site, keyed by the authored config's composition identity. Reserved names: `BOS_*` and `PORT` (the platform composes them into instance env). → plan 055 for the delivery model (reconciler assembles resolved values into `identityEnv`; ticket 13 swaps the KEK source).

## Stages — share links

Boot this composition on a hosted machine for a shareable URL — the tier agents ship through before promoting.

**Environment:** `FLY_API_TOKEN` for the fly substrate · `NEON_API_KEY` when `--data neon`.

```bash
bos stage deploy preview --account me.testnet --gateway my-app --image ghcr.io/repo@sha256:...
bos stage status preview
bos stage list
bos stage stop preview
bos stage destroy preview          # non-interactive runs require --yes
```

### `bos stage deploy`

Converge a runtime instance to a descriptor (idempotent — an unchanged descriptor is a no-op), then health-gate before returning the URL. The fly substrate boots one Fly app + machine; the docker substrate runs a local container (dev/CI only).

**Flags:** `<stage>` (positional) `--account` `--gateway` `--image` (required) `--substrate <docker|fly>` `--region <fly-region>` (default `FLY_REGION`, else `iad`) `--org <slug>` (Fly org — `fly-replay` needs the stage and host app in one org; default: the minted token's org; repeat per deploy — a changed org replaces the app) `--domain <domain>` (custom domain: publishes DNS + cert + BASE_URL; default `*.fly.dev`) `--data <pglite|neon>` (pglite in-machine, or a Neon project with Api/Auth branches) `--env K=V,...` (extra identity env; `BOS_*` and `PORT` are reserved) `--secret <val>` (BETTER_AUTH_SECRET; generated and printed once when absent)

The URL is `https://bos-<stage>-<hash>.fly.dev`. A failed deploy names its `kind` — a failed attempt can leave the Fly app/IP/cert allocated; `bos stage destroy <stage>` frees them. Health gates read the `/health` body (`status: "ready"`), not the status code.

### `bos stage status` / `list` / `stop` / `destroy`

`status` observes (running/stopped + URL + image); `list` needs `bos login` — reads the runtime's deployments; `stop` stops the machine; `destroy` releases the app's machines, app, and DNS/cert (interactive runs confirm; non-interactive require `--yes`).

## Plugins

### `bos plugin add`

Add a plugin attachment to the authored config from a local path, BOS reference, or remote URL.

**Flags:** `<source>` (positional) `--as <alias>` `--production <url>`

```bash
bos plugin add local:plugins/my-plugin                         # local plugin
bos plugin add bos://account/gateway                           # from BOS registry
bos plugin add https://cdn.example.com/remoteEntry.js           # remote URL
bos plugin add local:plugins/my-plugin --as my-alias            # with alias
bos plugin add local:plugins/my-plugin --production <prod-url>  # separate prod URL
```

→ [`plugin-development`](.) skill for plugin anatomy, contract/service/index pattern, and registration.

### `bos plugin remove`

Remove a plugin attachment from the authored config (inherited parent plugins cannot be removed locally).

**Flags:** `<key>` (positional)

```bash
bos plugin remove my-plugin
```

### `bos plugin list`

List all configured plugins with their sources (local vs remote), versions, and integrity hashes.

```bash
bos plugin list
```

Outputs each plugin's key, development source, production URL, local path, version, and SRI integrity hash.

### `bos plugin publish`

Build a single plugin, then pin its deterministic image-native production URL into the published config (`https://<domain>/bundles/<account>/<gateway>/<key>/`).

**Flags:** `<key>` (positional)

```bash
bos plugin publish my-plugin
```

→ [`plugin-development`](.) skill for build config (rspack.config.js), CLI lifecycle, and deploy workflow.

## Stages

The stage group (`bos stage deploy | status | list | stop | destroy`, see `bos stage --help`) converges named runtime stages on the hosting substrate — fly machines in production, docker locally (see `docs/self-deploy.md` → "Stage deploys").

### `bos stage credentials`

Assemble the hosting credentials the stage orchestrator signs with. Probes the provider CLIs (`flyctl`, `neon`), reports what is set on the environment, and prints a paste-ready env block for the runtime service; values are suppressed on non-interactive stdout (the `bos deploy` secret convention).

**Flags:** `--mint` `--name <token-name>` `--org <fly-org>`

```bash
bos stage credentials          # probe + report; prints the manual mint commands
bos stage credentials --mint   # also mint FLY_API_TOKEN (fly tokens create org) and NEON_API_KEY (neon api-keys create)
```

`--mint` drives the CLIs, which must be installed and signed in first (`flyctl auth login`, `neon auth`). Cloudflare is never minted automatically — the command prints `npx alchemy@latest provider cloudflare token` for you to run (it needs your Global API Key once and picks permission groups interactively). Set the assembled block on the service's environment; the deployments plugin warns at boot when a credential its substrate needs is missing.

## Types & DB

### `bos check --leg manifest` (was `bos check --leg manifest`)

Generate and fetch type definitions from configured API and plugin contracts. Runs automatically on `pnpm install`, `bos dev`, `bos build`, `bos plugin add`, and `bos plugin remove`. Also the hermetic local-resolution step: it writes `.bos/bos.resolved-config.json` and regenerates the ui route tree, so a fresh checkout needs exactly one `bos check --leg manifest` before `pnpm typecheck` to match CI.

**Flags:** `--leg <gate>` (repeatable) `--depth <pointer|entries|files>` `--json`

```bash
bos check --leg manifest                     # manifest refresh: types + composition map + resolved config
bos check --leg pins --depth entries         # pin→bytes proof: SRI every pinned entry document
bos check --leg manifest --json              # json gate verdicts
```

Pins-leg `--depth`: `pointer` (default) = chain + freshness; `entries` adds SRI per pinned entry; `files` hashes every named bundle file.

Generated files: `api-types.gen.ts`, `auth-types.gen.ts` (ui, api, host), `plugins-types.gen.ts`, plus the **composition map** — `.bos/generated/composition-map.json` + `ui/src/lib/composition-map.gen.ts` (the composition inventory: ui sources, backends incl. host/api/auth/plugins — remote ones carry the composed plugin version + contract hash — mounts, owned routes, shadowed claims). Route/service ownership questions ("who owns /settings?", "which auth-plugin version is composing?") are answered from the composition map — see `docs/agents/composition-map.md`; never by grepping `node_modules`. Uses `local:` sources in dev and production URLs in production mode.

Composed types (plan 113): when the authored config declares `types`, it reads each declared type through its `bos.lock.json` pin and writes `.bos/generated/types/index.ts` (an Effect validator and TypeScript type per type ID, a `Types` map and a `Composed` union over the IDs) and `.bos/generated/types/schema.json` (JSON Schema with the same union as `oneOf`, extra properties allowed). A type that isn't pinned, or a pinned record that no longer matches its pin, is listed under `failed` and nothing is written — run `bos lock` first. Two declarations of one type, short and account-qualified, are refused: declare one. A declaration with `{ "source": "types/<name>.ts" }` under the composition's own domain compiles from that file, under the same checks `bos types publish` applies, until it is published and pinned; after that the pin wins, and `bos lock --check` fails until it is.

**Runtime-map degradation:** strict in `bos check --leg manifest` — an unresolvable remote manifest fails the run so typecheck catches upstream renames; dev/build/train boots warn and continue. `BOS_MAP_ALLOW_UNRESOLVED=1` forces offline tolerance; `BOS_MAP_FETCH_TIMEOUT_MS` tunes the fetch timeout.

### `bos db studio`

Open Drizzle Studio for inspecting a plugin's database.

**Flags:** `<plugin>` (positional, default: `api`)

```bash
bos db studio             # open Drizzle Studio for the API database
bos db studio auth        # open for the auth plugin
bos db studio my-plugin   # open for a custom plugin
```

Requires the `DATABASE_URL` secret to be set on the target plugin. Uses the plugin's drizzle.config.ts for schema discovery.

## The tasks you will actually be given

**"Regenerate the types."** `bos check --leg manifest` — or `pnpm run typecheck` (regenerates first). Never hand-edit `*.gen.ts` files.

**"Which command deploys?"** `pnpm run deploy` (the full train, tiered by the authored config: preflight → build → upload → publish → host legs when `ci.railway.service` or an owned image says self-deploy). Config-only republish is `bos publish`; one plugin is `bos plugin publish <key>`.

**"What release am I on?"** `bos manifest` — the resolved release manifest and its source; `--check` adds the compat gate. `bos upgrade --check` is the manual drift alarm against the latest release.

**"What is running right now?"** `bos ps` (processes), `bos status` (health/versions), `.bos/logs/dev-latest.log` (logs).

**"Something is red."** `bos doctor` — session, slots, serving verdict, recent errors. `bos compose status` targets the live session first.
