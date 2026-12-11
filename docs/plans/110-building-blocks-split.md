# 110 — The building-blocks split: `every-remote`, `every-plugin`, `everything-dev`, one runtime

Written 2026-12-11 against commit `94ec6b6b`. The migration plan for
[ADR 0072](../adr/0072-building-blocks-three-packages.md) — deliverable 2 of
issue [#1440](https://github.com/everything-project/everything-dev/issues/1440).
Scheduled at plan [109](./109-slim-stack.md)'s **P2 (structural slimming)**,
sequenced behind the P1 sensor tickets.

## The target

| package | duty | gets | loses |
|---|---|---|---|
| `every-remote` (new) | how a remote module is named, built, described, served, loaded | `identity`, `remote-entry`, `version-manifest`, `shared-deps-spec`, `build/rspack`, `dev/`, `ui/manifest`, `build/ui`, the route-composition engine, the registry-key **parser** | — |
| `every-plugin` | plugin semantics only | — | the five `@module-federation/*` deps, `react`/`@tanstack/react-router` required peers, the three UI build hard deps, `ManagedRuntime.make` |
| `everything-dev` | the operator (`bos`, resolution, registry, deploy, verify) | the single `ManagedRuntime`, the registry-key **fetcher** | nothing material |

Dependency arrows: `every-plugin → every-remote`; `everything-dev → both`;
`every-remote → neither`. The unit is `api/` and/or `ui/` with `bos.app.ts` +
`bos.dev.ts` ([#1035](https://github.com/everything-project/everything-dev/issues/1035),
[#348](https://github.com/everything-project/everything-dev/issues/348)).

## Legs

**L0 — prerequisites (in flight elsewhere).** #1035, #348, plan 109's P1.
The split touches every plugin once; the per-unit migrations land first so the
one window stays one.

**L1 — cut `every-remote`.**

1. New package `packages/every-remote`; move the remote mechanics and UI
   composition modules listed above. `every-plugin` re-exports moved paths
   through its existing subpaths for one rc cycle (children upgrade via
   `bos upgrade`, then the shims delete).
2. `react`, `@tanstack/react-router` become **optional peers of `every-remote`**,
   imported only behind its `ui` subpaths. The `@module-federation/*` deps move
   to `every-remote` (catalog pins unchanged).
3. **Guard test lands with the split:** nothing outside `ui/` imports react or
   TanStack — fail the build on violation.
4. Both package.jsons gain `description`s; every-plugin's README states its
   purpose (#1440's acceptance).

**L2 — registry-key seam (small, lands before the split if #1494 is ready).**

1. Land [#1494](https://github.com/everything-project/everything-dev/pull/1494):
   `resolveRegistryKey` in everything-dev, structured as **pure parser + fetcher**
   (parser: key string → coordinates → entry match, no I/O; fetcher: FastKV read,
   config access, validation). #1493 is closed — every-plugin keeps taking a
   plain `{ module | remote }` map (decision:
   [#1444 comment](https://github.com/everything-project/everything-dev/pull/1444#issuecomment-7633065881)).
2. `createPluginRuntime` accepts `entryIntegrity` (SRI) — the manifest type
   already carries it; copy the federation service's fetch-hook pattern. The
   ADR 0046 spine reaches the standalone consumer.
3. PR body states the coverage caveat: config-based resolution covers plugins
   published with pinned versions (~40 of 111 live entries at writing).
4. Post-split, the parser file-moves to `every-remote`; the fetcher stays.

**L3 — the runtime inversion.**

1. everything-dev owns the single `ManagedRuntime`: the host's
   `program.ts:571` runtime and `ssr-render`'s `FederationLifecycle` fold into
   one runtime layer built and owned by everything-dev, booted by the host.
   (`codegen/api-contract.ts:291`'s module-cached resolver runtime is an
   internal CLI detail — leave it.)
2. `every-plugin`'s `PluginRuntime` stops calling `ManagedRuntime.make`
   (`runtime/index.ts:430`): `usePlugin` becomes a Layer/Service the runtime
   owner builds into its own runtime. `createPluginRuntime`'s contract changes —
   this is the break, and the reason the split waits for L0.
3. The `everything-dev/db` MF share inverts: the runtime owner provides it;
   ADR 0070's undeclared-external note and the `tsdown.config.ts` plugin retire.

**L4 — key pinning (after #1469).**

1. [#1469](https://github.com/everything-project/everything-dev/issues/1469)
   decomposes `runPublishTrain` into Effect services.
2. [#1495](https://github.com/everything-project/everything-dev/pull/1495) lands
   as one leg: each remote publishes under its own registry key, **writing the
   block height** so `key@blockHeight` resolution works from day one.
3. Keys stay a mirror — the authored config is authoritative, always.

**L5 — sync retirement.** After the layout migration reaches children through
`bos upgrade`, `bos sync` retires and the lock's `template` section goes with it
(ADR 0042 amendment).

## Non-goals

- Commerce stays out of this repo (#1500–#1503 live in everything.market);
  the framework keeps only the typed-client plumbing (#1498) and the
  capability query (#1501).
- The types-registry pattern (declare/resolve, index families, validation at
  write) is mapped onto the split in #1440 but **not settled** — no build until
  chosen.

## Gates

- `pnpm run typecheck`, `pnpm run lint`, full `everything-dev` suite green per leg.
- `bos mf check` green across host + all local plugins after each leg (the
  shared-singleton skew class is the live risk — ADR 0036/0037).
- A backend-only plugin workspace (e.g. `plugins/registry`) installs no react/
  TanStack/rsbuild-react — assert in CI.
- Children converge: one `bos upgrade` against a generated child applies the
  layout and boots.
