# 0072 — Building blocks — `every-remote`, `every-plugin`, `everything-dev`, and one runtime

Date: 2026-12-11
Status: Accepted (direction, sequenced — issue [#1440](https://github.com/everything-project/everything-dev/issues/1440); the migration plan is [plan 110](../plans/110-building-blocks-split.md); amended 2026-12-14 — the pinned-contract loader lands in `every-plugin`; 2026-12-18 — the remote-runtime seam arrives at L1 pre-assembled)

Depends on: ADR 0002 (plugin build composition), ADR 0003 (every-plugin CLI contract), ADR 0008 (manifest composition), ADR 0034 (release manifest), ADR 0036 (three pin planes), ADR 0037 (shared singletons), ADR 0040 (registry wire), ADR 0042 (composition lockfile), ADR 0046 (verification spine), ADR 0070 (db shared runtime module).

## Context

`every-plugin` spans three duties in one package (8,265 lines at decision time):

| duty | lines | contents |
|---|---|---|
| plugin semantics | ~2,800 | `plugin.ts` (251), `runtime/` (2,052), `errors` (149), `schema`, `client` (20), `types` (321) |
| remote mechanics | ~3,160 | `identity` (39), `remote-entry` (237), `version-manifest` (173), `shared-deps-spec` (549), `cli` (100), `build/rspack` (~1,336), `dev/` (726) |
| UI composition | ~2,240 | `ui/manifest` (1,227), `build/ui` (1,014) |

The costs of the bundle:

- **Frontend taxes backend plugins.** `react` and `@tanstack/react-router` are
  required peers; `@rsbuild/plugin-react`, `@tanstack/router-plugin`,
  `@tanstack/router-generator` are hard dependencies. A backend-only plugin
  installs all of it.
- **Skew surface grows with surface.** `every-plugin` is a critical core shared
  singleton (ADR 0036's model; `shared-deps-spec.ts` pins it exact-version with
  `strictVersion`, policed by `compareSharedIdentity` and `bos mf check`). Every
  capability added is release-skew tax on host and every plugin — the rc.10/rc.11
  singleton-skew outage (ADR 0037) and a host module built against every-plugin
  rc.18 refusing to boot under everything-dev rc.48 are the same class.
- **Runtime ownership is split.** `ManagedRuntime.make` runs in four places:
  every-plugin's runtime (`runtime/index.ts:430`), the host (`program.ts:571`),
  the host's SSR lifecycle (`ssr-render.ts:152`), and a codegen resolver
  (`codegen/api-contract.ts:291`). Meanwhile the plugin contract is already
  Layer-native — `initialize` returns an Effect `Layer` built against the plugin's
  lifecycle scope, `buildScoped`/`buildScopedContext` exist — so the plugin half
  of the inversion is done; only runtime ownership is unresolved.
- **A latent reverse edge.** every-plugin's loader pulls the `everything-dev/db`
  MF share; the edge is kept undeclared and bundler-external purely because a
  declared `every-plugin → everything-dev` dependency would cycle (ADR 0070, the
  `tsdown.config.ts` external note).
- **Registry keys have no settled home.** Registry-key resolution
  (`resolveRegistryKey`) landed in everything-dev ([#1494](https://github.com/everything-project/everything-dev/pull/1494))
  while [#1440](https://github.com/everything-project/everything-dev/issues/1440)'s
  mapping leans "addressing/resolution → every-remote"; keys cannot pin their
  write (`key@blockHeight`), and the standalone runtime accepts no integrity pin
  even though version manifests already carry `entryIntegrity` (SRI) — the ADR
  0046 spine stops at the standalone consumer's doorstep.

Module Federation stays; no upstream work is required.

## Decision

**Three packages, one duty each, and one runtime above them.**

1. **`every-remote`** — how a remote module is named, built, described, served,
   and loaded. Owns the `@module-federation/*` dependencies, the remote
   mechanics, the UI composition engine, and the route-composition engine.
   `react` and `@tanstack/react-router` become **optional peers, kept behind the
   `ui` subpaths**; one guard test: nothing outside `ui/` imports them.
   Depends on neither of the other packages.
2. **`every-plugin`** — plugin semantics only: `createPlugin`, runtime, errors,
   schema, client (~2,800 of today's lines). Depends on `every-remote`; no
   frontend peers.
3. **`everything-dev`** — the operator: `bos`, descriptor resolution, registry,
   deploy, verify; wires the generic engine to platform policy. Depends on both.
   Unchanged in duty (ADR 0031's shape stands).
4. **The unit is `api/` and/or `ui/`**, each carrying `bos.app.ts` (authored,
   published) and `bos.dev.ts` (overlay, never published). Root `ui` and `api`
   are units too; an app is a unit that composes other units. Sequenced behind
   [#1035](https://github.com/everything-project/everything-dev/issues/1035)
   (per-unit `api/` folder form) and
   [#348](https://github.com/everything-project/everything-dev/issues/348)
   (per-unit authored descriptor) so units migrate once.
5. **Registry keys split format from source.** The pure parser (key string →
   coordinates → entry match) lives in `every-remote`; the fetcher (FastKV read,
   config access, validation, integrity) stays in `everything-dev`. Keys stay a
   **mirror** of the authored config — never authoritative. Keys may **pin their
   write**: `key@blockHeight`, riding the registry client's existing history
   surface — the registry-key analog of ADR 0034's immutable `versions/<v>.json`
   records. The standalone runtime accepts an `entryIntegrity` (SRI) pin,
   extending the ADR 0046 spine to the edge.
6. **One runtime.** `every-plugin` stops constructing `ManagedRuntime`;
   plugin bundles export remote-loaded Effect `Services`/`Layers` only.
   `everything-dev` owns the single `ManagedRuntime` (the host boots it;
   `ssr-render` folds into it) and provides the framework plugins build with.
   This finishes the Layer-native plugin contract and dissolves ADR 0070's
   undeclared edge: with the runtime owned above the plugins, the `everything-dev/db`
   share is provided by the runtime owner rather than reached up from below.

## Consequences

- A backend-only plugin drops the react/TanStack/rsbuild-react installs; the
  UI guard test keeps the frontend peers optional forever.
- `every-plugin` shrinks to plugin semantics; the shared-singleton skew surface
  shrinks with it. Version skew across the three packages stays the
  `bos mf check` / `SharedSingletonSkewError` class — the release manifest pins
  move together (ADR 0034).
- The four `ManagedRuntime.make` sites collapse to the host's one; the codegen
  resolver's module-cached runtime is an internal CLI detail and may stay.
- `ADR 0070`'s undeclared-external note retires when the db share inverts.
- Sync's last job is delivering the layout to children; the lock's `template`
  section retires with sync (ADR 0042 amendment path).
- Commerce stays out of this repo (the everything.market project); the framework
  keeps only the federation plumbing ([#1498](https://github.com/everything-project/everything-dev/issues/1498),
  [#1501](https://github.com/everything-project/everything-dev/issues/1501)).
- The types-registry question (declare/resolve → `every-remote`; publish
  verification + index families → `everything-dev`; validation at write → the
  using plugin's runtime) maps onto the split but is **not settled** — do not
  build until the pattern is chosen (#1440's open decision).

## Amendment (2026-12-14): the pinned-contract loader lands in `every-plugin`

#1505 recorded the pinned-contract loader's destination as `every-remote` at
plan 110 L1. Landing the typed client (#1498) reversed that: the loader feeds
the client, and the client is plugin semantics, so `loadPinnedContract` lives
in `every-plugin/integrity` beside `fetchAndCheck` and `PinnedFetch` (PR
#1538, consolidated into the one module in review). Only the fetch-and-SRI
check rides `version-manifest` to `every-remote` at L1. everything-dev's
`Verifier` keeps the engine and delegates the check to it, so the ADR 0046
single-implementation rule holds.

## Amendment (2026-12-18): the remote-runtime seam arrives at L1 pre-assembled

Plan 124 built the future `every-remote`'s seam surface early, inside
`every-plugin/src/remote-runtime/` (exported as `every-plugin/remote-runtime`,
direction-guarded so nothing outside the seam directory imports it): the
IntegritySpine, the provision builders (`HOST_PROVIDED_DEPS`, the shared
loader-table contract), the one MF spawn site, and the instance internals.
Consequences for the split's sequencing:

- **L1 ("extraction") shrinks from a project to a parameter.** The seam's
  module boundaries, its service-value constructor shape, and its direction
  guards are already the package's shape; the split moves the directory and
  re-points the export, and children keep compiling against the same
  specifier via a re-export shim if needed.
- **Point 5's "standalone runtime accepts an `entryIntegrity` pin" is
  already true as a parameter, not work.** The spine's constructor takes
  the pin ledger as a service value; a standalone `every-remote` runtime
  passes its own ledger or reuses the deploy flow's. No new design is
  needed at L2 — the compose machinery arriving early is what makes that
  so.
- The db demotion (ADR 0070, amended 2026-12-18) dissolved the undeclared
  `every-plugin → everything-dev` edge ahead of the split; the
  "everything-dev/db share is provided by the runtime owner" language in
  point 6 reads as "provided by the process require cache" now — same
  guarantee, one less negotiation.
