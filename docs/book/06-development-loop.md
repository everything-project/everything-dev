---
title: "06 · The development loop"
description: What bos dev actually does (preflight, ports, process supervision, logs), what hot reload reaches and what needs a restart, and the two rules that keep builds honest.
order: 60
tags:
  - book
---

# 06 · The development loop

`pnpm run dev` starts the whole runtime from source: host, UI, API, auth, and every
local plugin, with the same databases and the same composition code production uses.
It needs no `.env` and no external services. The loop is tuned so that the code you
edit is the code being served, and when it is not, the loop says so.

## What happens on boot

1. Preflight repairs retired state once and refuses unsafe setups, such as two
   services pointed at one PGlite directory.
2. The seed phase runs when the config declares one, before anything serves.
3. The prerequisite train checks each framework package's dist and rebuilds only
   what is stale. A failure is loud; a silent skip shipping stale dists is not allowed.
4. Ports are allocated as one block, validated and acquired atomically.
5. Units are spawned and supervised until each reports ready.

## Ports are scoped resources

One base port derives the whole layout (host `N`, API `N+1`, auth `N+2`, UI `N+3`,
plugins from `N+10`), so the defaults are UI `3003`, API `3001`, auth `3002`. If the
preferred block is busy, the session takes the next one and says who holds the old
one; the drift is announced but never persisted. Only ports you pass explicitly are
remembered, and a pinned port that is occupied fails instead of moving. A port cannot
outlive the session that owns it. ([ADR 0012](../adr/0012-ports-as-scoped-resources.md))

`bos ps` lists the tracked processes; `bos kill` stops them, escalating from SIGTERM
to SIGKILL and verifying the ports are actually free.

## The release-artifact cache

`bos init` and the types generator keep ref-keyed artifacts under
`~/.cache/everything-dev/templates/`: the release template tarball
(`<ref>.tar.gz`), starter-composition locks (`locks/<release>/<composition>.pnpm-lock.yaml`),
and each tarball's resolved-commit sidecar. Release refs are immutable
([ADR 0034](../adr/0034-platform-release-manifest.md)), so entries never go stale: a warm
spawn downloads nothing and installs with a frozen lockfile, and a corrupt entry is
discarded and re-fetched on the next use. Deleting the directory is always safe,
because it is a performance cache, never a source of truth; the release record and the
registry are. The dev session also stamps every spawned unit with `BOS_DEV_SERVER`
(see [ADR 0048](../adr/0048-the-boot-seam.md)), which is what flips a build to
the dev shape: unhashed entry filenames and the generation marker the host's
plugin loading consumes. Builds outside a dev session (deploys, container builds)
never see the stamp, and that is the contract: build shape for anything that
publishes, dev shape for anything a session supervises.

## One supervision core, two policies

Every unit (a child process, the in-process host, or a bare readiness probe) ends
in `ready`, `failed`, or `down`. There is no fourth, silent state, and a failed start
never yields a handle.

| Mode | A failed unit means |
|---|---|
| `dev` | Restart on a bounded, jittered schedule; then a loud `failed` |
| `start` | The session fails and the container exits non-zero, the boot verdict the deploy smoke watches |

Readiness is an HTTP probe against each unit's readiness path, never a pattern
matched on log output. Production never restarts a failed unit: restarts exist to
keep development flowing, not to mask failure. ([ADR 0048](../adr/0048-the-boot-seam.md))

## Logs

Every process's output passes through one pipeline (normalize multi-line records,
classify by level and category, filter by level) and fans out to three sinks that
agree by construction: the screen tail and its export show the filtered stream; the
file under `.bos/logs/` receives everything, and `dev-latest.log` is the stable alias
for the newest session. `--log-level` or `BOS_LOG_LEVEL=info`
restores the bootstrap chatter that is hidden by default; `DEBUG=1` shows all.
([ADR 0016](../adr/0016-unified-log-pipeline.md))

A severity the writer stated is never downgraded, and each sink's threshold is stated rather than
implied: the file takes everything, the screen and its export take the resolved level. A unit's
identical consecutive lines fold into one run and leave as `line (xN)` when the run ends; errors
never fold. `bos dev --no-attach <unit>` mutes one unit on screen while the file keeps recording it.

`bos dev --plan` prints the unit set as JSON and exits without spawning, so a script can learn
what a session would run before booting it. One object per unit:

| Field | Meaning |
|---|---|
| `unit` | the unit key — `host`, `ui`, `api`, `auth`, `plugin:<id>`, or a derived sibling (`plugin-ui:*`, `builder:*`, `ui-static:*`) |
| `kind` | `serve`, `watch`, `oneshot` or `probe` |
| `owner` | the name the operator gave it — a plugin id, or the core unit's own name |
| `source` | `local` or `remote` |
| `command` | command and arguments; absent for a remote unit |
| `port` | the planned port, `0` when the unit serves nothing |
| `readiness` | the URL or path readiness is probed on |
| `attached` | `false` where `--no-attach` mutes the unit |

`bos dev --no-attach <unit>` (repeatable) mutes a unit on the on-screen tail; it still runs and the
log file still records everything. A name is `host`, `ui`, `api`, `auth`, a plugin id — which mutes
every unit it owns: its slot, ui companion and watcher — or an exact unit key. A name that matches
no unit fails the boot and lists the valid keys. Use `--plan` to discover the names first.

## What hot reload reaches

| You edit | Reaches the browser or API |
|---|---|
| UI source | On the next request; each compose is pinned to one build generation, so a rebuilt tree is served whole or not at all |
| A plugin's backend | Within seconds of its rebuild; the host adopts the new generation without a restart |
| The `api` or `auth` workspace | After a `bos dev` restart |

The last row is the one to remember. Host-mediated routes for `api` and `auth` mount
through the API handler, the MCP route, and the session middleware, so they stay
frozen at boot until the stack restarts.
([ADR 0049](../adr/0049-generation-scoped-ssr-composition.md),
[ADR 0051](../adr/0051-dev-plugin-adopt.md))

## SSR in dev

A ui-local session renders through SSR by default, without a flag. The supervisor decides per
session (local ui → SSR build and the loopback SSR container; `--no-ssr` → web-only
build + CSR shell; remote ui → CSR shell, with a startup notice saying so, because
production renders unpinned remotes client-side too). `--ssr` is accepted as a compat
no-op. The serving side obeys the same rule production does: the host renders server-side
when the composition materializes a verified SSR entry (the dev pin over loopback for a
local ui, the deployed pin for a remote one) and falls to the CSR shell otherwise. The
always-node-env build costs +0.59s of the ~2–3s rebuild (median, measured; plan 078
phase 0), which is why the default is on and the opt-out exists.
([ADR 0049](../adr/0049-generation-scoped-ssr-composition.md),
[ADR 0063](../adr/0063-ssr-composition-pin.md))

## Two resolution rules

Stale build output is the classic way for a monorepo to lie to itself. Two rules
close it:

- Bundler-configuration code resolves from source. A build config can never
  silently drop a setting because a package's dist is stale.
- Shipped code resolves from dist, and the train guarantees freshness. Build
  through the train (`pnpm run build [target]`), which refreshes every prerequisite
  first. Raw per-workspace builds bypass it and are unsupported.

Generated files (`*.gen.*`: route trees, types, entries) are rewritten by `dev`,
`build`, and `typecheck`. Never edit them, and never expect them to be committed.
([ADR 0018](../adr/0018-session-single-owner.md))

## Three commands, three questions

| command | config | bytes | watch | the question it answers |
|---|---|---|---|---|
| `bos dev` | local `bos.app.ts` | local source, dev servers, hot reload | yes | does my change work? |
| `bos start` | local `bos.app.ts` | local built dists over loopback | no | does this exact checkout ship? |
| `bos deploy` | local `bos.app.ts` | built + published to the registry/CDN | no | ship it |

When one of the three is red, `bos doctor` is the read: one report covering session,
slot parity, serving verdict, origin map, and recent errors
([ADR 0080](../adr/0080-diagnostics-layering.md)).

`bos start` is the middle. It runs the staleness-checked build train in the deploy
shape first (the same prerequisite resolution and env contract the deploy train
uses), then digests each built dist into a version manifest with locally computed
SRI (the loopback server is the storage boundary), serves the dists over loopback,
and boots through the production loading path: in-process host module, MF share
scopes, SSR containers, the compose payload + digest. Nothing about the loading
path is dev-shaped; only the bytes' origin is local. A slot whose `local:` workspace
doesn't exist on disk (an inherited remote, a stripped image) keeps its published
coordinates: start verifies the checkout's own workspaces, not everyone it extends.
([ADR 0071](../adr/0071-start-local-bytes.md))

`bos start --published` is the escape to the registry identity's config and
published bytes, the mode the image smoke runs; it fails loud without
`BOS_ACCOUNT`/`BOS_GATEWAY`. `--no-ssr` drops the SSR stamps and the compose falls
to the CSR shell.

## Working against the platform instead of locally

To find out whether a bug is yours or the platform's, run with the piece in question
loaded remotely (`bos dev --ui remote`, `--api remote`, or `--proxy`) and see
whether it still reproduces against the pinned release.

## Check it

- `bos doctor`: one read over the live session, slot parity, serving verdict, origin map, and recent errors.
- `bos ps`: processes, roles, ports.
- `.bos/logs/`: the ground truth for anything that happened.
- `pnpm run typecheck`: regenerates types first, so it is self-sufficient.

## Further reading

- The [`everything-dev#dev-workflow`](../../packages/everything-dev/skills/dev-workflow/SKILL.md) skill: starting servers, hot reload, the service-descriptor architecture.
- [Seed phase](../seed-phase.md): declaring idempotent seed steps.
- ADRs [0012](../adr/0012-ports-as-scoped-resources.md), [0016](../adr/0016-unified-log-pipeline.md), [0048](../adr/0048-the-boot-seam.md), the dev session's three mechanisms; [0049](../adr/0049-generation-scoped-ssr-composition.md) and [0051](../adr/0051-dev-plugin-adopt.md), hot reload; [0018](../adr/0018-session-single-owner.md), the resolution rules; [0063](../adr/0063-ssr-composition-pin.md), the SSR default and its opt-out.
- Next: [07 · Data](07-data.md).
