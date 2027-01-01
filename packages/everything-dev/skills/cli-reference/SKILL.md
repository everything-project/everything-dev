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

Identity is deferred: `bos login` stamps `account` into the authored config; the first `bos deploy` derives the domain from it. Workspaces come from `bos imports add`.

```bash
bos init                                # delta-only bos.app.ts + scaffolding, then install
bos init my-app                         # positional = directory (and the app name)
bos init --extends bos://account/gateway my-app   # from a specific parent
bos init --no-install --json            # machine-readable result + timings
```

#### `bos plugin add <key>`

```bash
bos plugin add local:plugins/my-plugin                         # local plugin
bos plugin add bos://account/gateway                           # from BOS registry
bos plugin add https://cdn.example.com/remoteEntry.js          # remote URL
bos plugin add local:plugins/my-plugin --as my-alias           # with alias
```

#### `bos dev`

A ui-local session renders through SSR without a flag (plan 078); `--no-ssr` opts out to a web-only build + CSR shell (`--ssr` is a compat no-op). Remote ui sessions keep the CSR shell — production renders unpinned remotes client-side too.

```bash
bos dev                   # full local (all services)
bos dev --api remote      # UI-only mode, use remote API
bos dev --ui remote       # API-only mode, use remote UI
bos dev --proxy           # local host proxies to remote API/UI
bos dev --remote-plugins auth --remote-plugins registry  # force specific plugins remote (repeatable flag)
```

#### `bos check`

Serving parity is `bos compose status`; served bytes are `bos verify`.

```bash
bos check        # one report, exit 1 on any red
```

#### `bos deploy`

**Tiers (#1735):** with `ci.railway.service` (or an owned runtime image — a Dockerfile at the config root or `BOS_IMAGE`) the train is **self-deploy**: after the publish it runs the runtime-image leg, the optional smoke gate, and the Railway redeploy. Without one it is **hosted**: the train ends at the publish, the platform's shared host serves the config, and no `RAILWAY_TOKEN` is needed.

**Image legs** (image / smoke / railway) report per-leg outcomes (✓ ok / – skipped / ✗ failed) and are tier-aware (ADR 0020/0021): a runtime that owns its image is "root" and must pin a digest before Railway; a runtime inheriting the universal image is "child" — its image ref derives from the platform release manifest (`release:` pin, ADR 0034). The deploy exits 0 whenever the config publishes and no leg failed. `ci.image` in an authored config fails the deploy with a migration pointer.

```bash
bos deploy                              # the full train, tiered by the authored config
bos deploy --packages local             # build/upload only this repo's local workspaces
bos deploy --no-build                   # republish the current dists, skip the build train
bos deploy --service my-railway         # override the Railway service (makes the deploy self-deploy)
```

The full generated catalog — every command, flag, and default, including the advanced groups — is [docs/cli.md](../../../docs/cli.md).

## The tasks you will actually be given

**"Regenerate the types."** `bos types gen` — or `pnpm run typecheck` (regenerates first). Never hand-edit `*.gen.ts` files.

**"Which command deploys?"** `pnpm run deploy` (the full train, tiered by the authored config). Config-only republish is `bos publish`; one plugin is `bos plugin publish <key>`.

**"What release am I on?"** `bos manifest` — the resolved release manifest and its source; `--check` adds the compat gate. `bos upgrade --check` is the manual drift alarm against the latest release.

**"What is running right now?"** `bos ps` (processes), `bos status` (health/versions), `.bos/logs/dev-latest.log` (logs).

**"Something is red."** `bos doctor` — session, slots, serving verdict, recent errors. `bos compose status` targets the live session first.
