---
name: cli-reference
description: Quick reference for all bos CLI commands — flags, options, environment settings, and links to detailed guidance in related skills. Use when any bos command comes up or the user needs a CLI overview.
metadata:
  sources: "packages/everything-dev/src/contract.ts,packages/everything-dev/src/cli/flags.ts,packages/everything-dev/src/services/env-registry.ts"
---

> **Config form:** the authored config is `bos.app.ts` (canonical, preferred when both exist). A legacy `bos.config.json` is still supported for older children. Where this doc says `bos.config.json` for the *local authored file*, read "the authored config". The published artifact on FastKV keeps the key name `bos.config.json`.
# CLI Command Reference

The `bos` commands, front door first — the loop commands, everything else under **Advanced** — is `bos --help`. Flags and defaults are generated from the option schemas; the deep dives are curated.

## The loop

| | |
|---|---|
| `bos init <directory>` | Create a minimal app that extends a published runtime |
| `bos search <query>` | Find published apps to adopt |
| `bos plugin add <key>` | Compose a plugin — types regenerate, the delta prints |
| `bos dev` | Run the app locally |
| `bos check` | One verdict: every gate in one pass |
| `bos deploy` | Build, publish, and ship — the deploy train |

`bos check` is what a harness-owned agent loop runs after every change.

## The loop, in depth

#### `bos init <directory>`

Create a minimal app that extends a published runtime — an authored descriptor plus the workspace scaffolding, no identity, no prompts

Identity is deferred: `bos login` stamps `account` into the authored config; the first `bos deploy` derives the domain from it. Workspaces come from `bos imports add`.

```bash
bos init                                # delta-only bos.app.ts + scaffolding, then install
bos init my-app                         # positional = directory (and the app name)
bos init --extends bos://account/gateway my-app   # from a specific parent
bos init --no-install --json            # machine-readable result + timings
```

| Flag | Type | Description | Default |
|---|---|---|---|
| `--extends` | `string` | Parent to extend from (e.g. bos://account/gateway or account/gateway) — defaults to the platform |  |
| `<directory>` | `string` | Target directory — also the app name |  |
| `--no-install` | `boolean` | Skip pnpm install | false |
| `--json` | `boolean` | Print the result as JSON | false |

#### `bos plugin add <key>`

Compose a plugin: <key> resolves from the extends chain (parent first, ADR 0058) or an explicit --source; types regenerate; prints the composition delta line `plugin.added key=<key> scope=<app|plugins> mounts=<routes|none> secrets=<names|none> ref=<ref|none> skill=<intent-skill>`

```bash
bos plugin add local:plugins/my-plugin                         # local plugin
bos plugin add bos://account/gateway                           # from BOS registry
bos plugin add https://cdn.example.com/remoteEntry.js          # remote URL
bos plugin add local:plugins/my-plugin --as my-alias           # with alias
```

| Flag | Type | Description | Default |
|---|---|---|---|
| `<key>` | `string` | Plugin key to compose (positional) — resolved from the extends chain when no --source is given (ADR 0058); a source-shaped value (local:/bos://https://) is treated as the source |  |
| `--source` | `string` | Explicit plugin source (local:path, bos://account/domain, or URL) — wins over extends-chain resolution |  |
| `--as` | `string` | Plugin alias |  |
| `--production` | `string` | Production URL override |  |

#### `bos dev`

Start a development session

A ui-local session renders through SSR without a flag (plan 078); `--no-ssr` opts out to a web-only build + CSR shell (`--ssr` is a compat no-op). Remote ui sessions keep the CSR shell — production renders unpinned remotes client-side too.

```bash
bos dev                   # full local (all services)
bos dev --api remote      # UI-only mode, use remote API
bos dev --ui remote       # API-only mode, use remote UI
bos dev --proxy           # local host proxies to remote API/UI
bos dev --remote-plugins auth --remote-plugins registry  # force specific plugins remote (repeatable flag)
```

| Flag | Type | Description | Default |
|---|---|---|---|
| `--host` | `local | remote` |  | "local" |
| `--ui` | `local | remote` |  | "local" |
| `--api` | `local | remote` |  | "local" |
| `--auth` | `local | remote` |  | "local" |
| `--remote-plugins` | `string (repeatable)` | Repeatable: pass --remote-plugins <id> per plugin to force remote |  |
| `--proxy` | `boolean` |  | false |
| `--ssr` | `boolean` | Compat no-op when true; --no-ssr opts a ui-local dev session out of the SSR container (web-only build, CSR rendering) |  |
| `--port` | `number` |  |  |
| `--api-port` | `number` |  |  |
| `--ui-port` | `number` |  |  |
| `--auth-port` | `number` |  |  |
| `--plugin-port-start` | `number` |  |  |
| `--verbose` | `boolean` | Print boot timings after ready (phases, per-unit ready, total; also gates the bootstrap phase summary) | false |
| `--log-level` | `error | warn | info | debug` | Log tail level: error, warn (default), info, or debug (overrides BOS_LOG_LEVEL; the file always gets everything) |  |
| `--plan` | `boolean` | Print the unit plan as JSON — unit, kind, owner, command, port, readiness — and exit without spawning anything |  |
| `--only` | `string (repeatable)` | Repeatable: run only these units (comma lists work; names may be owner names, e.g. registry) plus the host and the named units' derived siblings |  |
| `--skip` | `string (repeatable)` | Repeatable: do not run these units (comma lists work) — their derived siblings are skipped too; the host always runs |  |
| `--no-attach` | `boolean` | Show unit status only — unit log lines stay in the log file and are not rendered into the session view |  |

#### `bos check`

One verdict: manifest refresh + install drift + lock + composition integrity + published pins + routes + workspace typecheck, all reading bos.manifest.json — --leg narrows

Serving parity is `bos compose status`; served bytes are `bos check --leg pins`.

```bash
bos check        # one report, exit 1 on any red
```

| Flag | Type | Description | Default |
|---|---|---|---|
| `--leg` | `install | lock | manifest | composition | pins | routes | types` | Repeatable: run only these legs (default: all) |  |
| `--depth` | `pointer | entries | files` | Pins-leg walk depth (default: pointer) — entries also SRI-verifies every pinned entry document, files hashes every bundle file they name |  |
| `--timeout-ms` | `number` | Per-gate network timeout for remote checks | 15000 |
| `--json` | `boolean` | Print the result as JSON | false |

#### `bos deploy`

Deploy train: preflight → build → upload bundles → publish config, plus the host legs the authored config asks for — with ci.railway.service or an owned runtime image (self-deploy) the train also builds/pins the runtime image and redeploys Railway; without one (hosted) it ends at the publish and the platform's shared host serves the config

**Tiers (#1735):** with `ci.railway.service` (or an owned runtime image — a Dockerfile at the config root or `BOS_IMAGE`) the train is **self-deploy**: after the publish it runs the runtime-image leg, the optional smoke gate, and the Railway redeploy. Without one it is **hosted**: the train ends at the publish, the platform's shared host serves the config, and no `RAILWAY_TOKEN` is needed.

**Image legs** (image / smoke / railway) report per-leg outcomes (✓ ok / – skipped / ✗ failed) and are tier-aware (ADR 0020/0021): a runtime that owns its image is "root" and must pin a digest before Railway; a runtime inheriting the universal image is "child" — its image ref derives from the platform release manifest (`release:` pin, ADR 0034). The deploy exits 0 whenever the config publishes and no leg failed. `ci.image` in an authored config fails the deploy with a migration pointer.

```bash
bos deploy                              # the full train, tiered by the authored config
bos deploy --packages local             # build/upload only this repo's local workspaces
bos deploy --service my-railway         # override the Railway service (makes the deploy self-deploy)
```

| Flag | Type | Description | Default |
|---|---|---|---|
| `--status-list` | `boolean` |  | false |
| `--env` | `production | staging` | Environment: production or staging | "production" |
| `--build` | `boolean` | Run the staleness-checked build train before the publish (default: true; --no-build republishes the current dists) | true |
| `--dry-run` | `boolean` | Preview what would be deployed without writing | false |
| `--verbose` | `boolean` |  | false |
| `--packages` | `string` | Comma-separated keys, 'all' (default), or 'local' (only this repo's local plugins hosted via 'local:…') | "all" |
| `--network` | `mainnet | testnet` | NEAR network: mainnet or testnet |  |
| `--private-key` | `string` |  |  |
| `--service` | `string` | Override the Railway service name from the authored config — naming a service makes the deploy self-deploy (the image + host legs run) |  |
| `--registry` | `string` | Override FastKV registry contract account (defaults: dev.everything.near / dev.allthethings.testnet) |  |
| `--image-digest` | `string` |  |  |
| `--full-upload` | `boolean` | Re-upload every dist file instead of diffing unchanged files against the previous deploy | false |
| `--force-build` | `boolean` | Force every prerequisite workspace rebuild even when the content-hash staleness oracle judges them fresh | false |
| `--smoke` | `boolean` | After publish, boot the runtime image against the just-published config and gate the Railway promotion on it — a red smoke rolls the config back to the previous snapshot | false |
| `--require-smoke` | `boolean` | Fail the deploy before publish when the smoke gate cannot run on this host (no docker daemon) — pass alongside --smoke in CI to demand the gate actually ran | false |
| `--force-railway` | `boolean` | Run the Railway redeploy even when the published diff touches only SnapshotWatch-adopted surfaces (ui-only deploys skip it by default) | false |

The full generated catalog — every command, flag, and default, including the advanced groups — is [catalog.md](./catalog.md) alongside this skill (also rendered at `docs/cli.md` in the repository root).

## The tasks you will actually be given

**"Regenerate the types."** `pnpm run typecheck` (regenerates first). Never hand-edit `*.gen.ts` files.

**"Which command deploys?"** `pnpm run deploy` (the full train, tiered by the authored config). Config-only republish is `bos publish`; one plugin is `bos plugin publish <key>`.

**"What release am I on?"** `bos manifest` — the resolved release manifest and its source; `--check` adds the compat gate. `bos upgrade --check` is the manual drift alarm against the latest release.

**"What is running right now?"** `bos ps` (processes), `bos status` (health/versions), `.bos/logs/dev-latest.log` (logs).

**"Something is red."** `bos doctor` — session, slots, serving verdict, recent errors. `bos compose status` targets the live session first.
