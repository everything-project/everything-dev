# 0071 — `bos start` serves local bytes: the checkout-verification mode

Date: 2026-12-08
Status: Accepted (2026-12-08 — issue #1282)

## Context

`bos start` resolved its config half correctly (explicit `--config-path` outranks the
registry identity; a bare start reads the local `bos.app.ts`) but its **bytes** half
came from the registry: the boot forced every source remote in production-mode
resolution, and a composition lockfile (ADR 0042) then stamped the last-published
pins over the resolved composition. On a feature branch, `bos start` booted the
published rc — none of the branch's changes were in it. Separately, the CLI bin runs
`packages/everything-dev/dist` and nothing guarded dist-vs-source staleness at start
boot: a merged-main `bos dev` crashed on a stale dist export until a full
`pnpm run build` (the dev-mode warning "everything-dev was rebuilt — restart bos dev"
was exactly this class, unguarded in start).

So the three commands were:

| command | config | bytes | watch |
|---|---|---|---|
| `bos dev` | local `bos.app.ts` | local source, dev servers, hot reload | ✓ |
| `bos start` | local `bos.app.ts` | **the published runtime** — not this checkout | ✗ |
| `bos deploy` | local `bos.app.ts` | built + published to the registry/CDN | ✗ |

The gap: nothing verified *this exact checkout* as it would ship, before a deploy.
Pre-merge validation (SSR of a facade, migrated auth pages through the core expose)
was only proven after deploying, or in dev mode — a different loading path (dev-slot
URLs, per-project dev servers, no built dists).

The shape already existed: the ADR 0009 regression fixture builds every workspace
from source, composes version manifests locally with SRI, serves the staged dists on
container-local loopback static servers, and boots `bos start --config-path` through
the full production topology (in-process host module, MF share scopes, SSR
containers, compose payload + digest).

## Decision

**`bos start` = production module topology, local bytes, no watch.**

1. **One byte-source rule, following the config source.** A local config source
   (explicit `--config-path` or a bare start) serves **local bytes**: the checkout's
   built dists over loopback. A registry-identity source (`BOS_ACCOUNT`/`BOS_GATEWAY`
   or `--account`/`--domain`) serves **published bytes** — today's behavior,
   bit-for-bit; the image smoke boots identity-driven and keeps working unchanged.
   `--published` requests the registry mode explicitly and fails loud without an
   identity; it never combines with `--config-path`.
2. **The build train runs first.** A local-bytes start runs the staleness-checked
   build train — `buildWorkspaceTargets` in the deploy shape (`NODE_ENV=production`,
   `DEPLOY=true`, `MF_BUILD_VERSION` stamped), the same prerequisite resolution and
   env contract the deploy train uses (ADR 0018) — for every local target. Dist
   bytes are never older than source; a target build failure fails the start loud.
3. **Local dists digest like deploy bundles.** Each local slot's dist composes its
   version manifest from its build reports with locally computed SRI — the loopback
   server is the storage boundary (the ADR 0009 amendment's rule, applied in
   process). The documents serve from memory; built trees stay byte-stable for the
   staleness oracle. A dist without a build report fails loud.
4. **The production loading path is the only loading path.** The rewritten authored
   config stamps each materialized slot with its loopback origin and digest — then
   the unchanged production resolution resolves pins over loopback, hashed entries
   derive, and the host boots exactly as it does against the CDN: per-source
   entries, MF share scopes, node SSR containers, the compose payload + digest. No
   second loading path is introduced.
5. **The workspace-existence guard.** A slot materializes only when its
   `local:` workspace exists on disk with a `package.json`. Remote-only checkouts,
   inherited remotes, and the stripped runtime image degrade to exactly the
   pre-existing behavior — the fixture's pre-rewritten configs pass through
   untouched. A remote-only slot keeps its published coordinates in every mode:
   start verifies the checkout's own workspaces, not the inherited ones.
6. **`--no-ssr` drops the SSR stamps**; the compose degrades to the CSR shell by
   the documented fallback (the regression csr variant proves the path).

The retired plan 062 (single-runtime-dev) rejected merging dev and start — watch
mode wants dev servers. This record is deliberately narrower: start's byte source
changes, the modes stay separate.

## Consequences

- `bos start` becomes the pre-merge verification tool: a branch proves SSR and
  migrations render through the production topology in CI before merge, with no
  registry round-trip and no image pull.
- The stale-dist boot class dies: the boot's bytes are built after the source is
  judged fresh by the same oracle the deploy train trusts.
- Agent and CI flows that want "run what I built" stop needing FastKV or Docker.
- A local-bytes start runs the full workspace build every boot (warm builds are
  seconds-to-minutes on this repo); the performance queue's boot-anatomy work
  (#1105 phase 3) owns any later gating of target builds on the oracle. The
  staleness guarantee is deliberately not traded for boot speed here.
- ADR 0009 amended: the regression fixture's local-production rewriting is the
  precedent this generalizes; the fixture itself keeps its staged-image flow.
- The start flag surface is: port block, `--config-path`, `--published`, `--no-ssr`,
  `--log-level`, `--env`, `--registry`, `--verbose` — schema-derived, one surface
  for both byte modes. The `--smoke` assertion surface (health, SSR, OpenAPI,
  in-image mf check) keeps working in both.
- The book's running chapter documents the dev/start/deploy mode matrix.
