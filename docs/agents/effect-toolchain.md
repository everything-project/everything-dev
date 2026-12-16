# The Effect + TypeScript 7 toolchain

Extracted from `AGENTS.md` — how the Effect v4 dev toolchain is wired, the vendored
Effect repository, and the TypeScript 7 configuration rules. The patterns themselves
live in [effect-patterns.md](effect-patterns.md).

## Effect DevTools

The repo standardizes on the Effect v4 dev toolchain:

- **TypeScript 7 (native, Go port) + Effect LSP** — `typescript` is `^7` in the catalog.
  `@effect/tsgo` is a root devDependency; `prepare` runs
  `effect-tsgo patch --oxlint`, which patches the native `tsc` and Oxlint with Effect
  diagnostics (and `pnpm run setup` runs `prepare`). Every workspace tsconfig enables
  the language-service plugin with `diagnostics: false` (Oxlint reports Effect rules to
  avoid duplication; `tsc --noEmit` still surfaces them as regular TS diagnostics).
- **Effect lint** — `pnpm run lint` = Biome (format/style) + `pnpm run lint:effect`
  (`oxlint --type-aware`, Effect rules from `@effect/tsgo`'s recommended preset in
  `.oxlintrc.json`; CI runs the same script) + `pnpm run lint:comments`,
  `pnpm run lint:handlers` (ADR 0077), and `pnpm run lint:context` (the
  agent-context ratchet). "Effect parity"
  rules that demand rewriting imperative code (`node-builtin-import`, `async-function`,
  `global-console`, `process-env`, `global-date`, `global-fetch`, `new-promise`,
  `crypto-random-uuid`, `global-timers`, `global-random`) are intentionally off — this
  is a mixed Effect/non-Effect codebase. Note `node-builtin-import`, `async-function`,
  and `new-promise` have no `-in-effect` variants in the preset, so turning them off
  removes even in-Effect coverage for those. Rules that are **errors** must be fixed in
  code, not suppressed.
- **Toolchain gate** — `scripts/ensure-effect-toolchain.mjs` no-ops when the dependencies
  and the patch markers are healthy — the vendored Effect clone is **not** part of
  checkout health. Three invocations, one stated permission each: the default (what
  `pnpm run prepare` runs) checks then repairs — clone and patch allowed, because the
  invocation states the intent; `--repair-local` (what the pre-push typecheck and Effect
  lint hooks run) repairs the patch in place — the patch reads only the prebuilt
  artifacts already in `node_modules`, so a hook stays network-free by construction and
  can never fetch or install; `--verify` checks only and fails loud with
  `pnpm install && pnpm run prepare`. Fresh worktrees push without the clone.
- **CI** — because CI installs with `--ignore-scripts`, the `lint-and-typecheck` job
  runs `pnpm run prepare` explicitly before lint/typecheck.
- **Lockstep** — `oxlint` and `oxlint-tsgolint` are version-locked to `@effect/tsgo`
  (e.g. tsgo 0.45.0 supports exactly oxlint 1.81/1.82 and oxlint-tsgolint 7.0.2001).
  Bump all three **together** (the Renovate rule groups them); a PR bumping one alone
  breaks the `prepare` patch and must be rejected.
- **Editor** — install the Effect VS Code/Cursor extension
  (`effectful-tech.effect-vscode`, recommended in `.vscode/extensions.json`) for fiber
  inspection and pause-on-defect. The language service requires the **workspace**
  TypeScript version, not the editor-bundled one.
- When adding Effect code, follow the enforced conventions: `Context.Service<TagName, Shape>()`
  tags; `return yield* new SomeTaggedError({...})` for definitive failure exits inside
  `Effect.gen` (tagged errors are yieldable directly; `Effect.fail` is reserved for
  plain/untagged errors).

## Vendored repositories

This project vendors the Effect v4 monorepo (the tag matching the `effect` catalog pin)
under `repos/effect` as a **gitignored, opt-in local clone** — pure reference material,
fetched on demand with `pnpm run effect:repo` (safe to re-run; aligns an existing clone
to the pin, no-op when current). Setup and the pre-push hooks never fetch it: nothing
in the lint or typecheck toolchain resolves from it.

- Treat `repos/effect` as **read-only reference material**: never edit it, never import
  from it — application code imports from package dependencies.
- Read `repos/effect/LLMS.md` before writing Effect code; for idiomatic v4 patterns
  treat `repos/effect/packages/effect/src` and its tests as the source of truth over
  documentation or web search. If the clone is absent, `pnpm run effect:repo` fetches
  it first.
- The vendored clone is **read-only reference material** (`LLMS.md`, the Effect source
  of truth) — nothing in the lint or typecheck toolchain resolves from it:
  `oxlint-tsgolint` is an npm package, and the patched binaries ship as prebuilt
  artifacts inside `@effect/tsgo-<platform>-<arch>` (verified 2026-11-29: the
  `effect-tsgo patch --oxlint` patcher has zero references to the unpublished
  `@effect/oxc`). Deleting `repos/` only loses the reference material; `pnpm run lint`
  still works.
- Bumping the `effect` catalog pin means moving the clone: re-run
  `pnpm run effect:repo` (it fetches and checks out the new pinned tag).
- Pattern references live in [Effect patterns](effect-patterns.md).

## TypeScript configuration (TS 7)

Parent-owned workspace tsconfigs (`host/`, `packages/*`) extend the root
`tsconfig.base.json` (strict flags, `module`/`target` ESNext, `moduleResolution: bundler`,
and the `@effect/language-service` plugin entry). **Scaffolded tsconfigs** — `ui/`,
`api/`, `plugins/*` — are copied verbatim into generated child projects by `bos init`
and `bos upgrade`, so they must stay **self-contained** (no `extends` into the parent
repo; the child has no parent base file). Rules that keep the repo TS 7-compatible:

- **`extends` does not merge arrays** — a child that declares its own `plugins` or
  `types` array replaces the base's entirely. Parent-owned tsconfigs must not redefine
  `plugins`; `types` is intentionally per-workspace (TS 7 no longer auto-includes
  `@types/*`, so every workspace that touches Node globals declares `"types": ["node"]`
  explicitly).
- **`baseUrl` is removed in TS 7** — never use it; `paths` entries resolve relative to
  the tsconfig file.
- **Emitting configs** (`outDir`/`emitDeclarationOnly`) must set an explicit `rootDir` —
  TS 7 no longer infers the common source directory — and an explicit `types`. Emitting
  configs must not use `paths` that point at sibling workspaces' **sources** (pulls
  files outside `rootDir`); resolve sibling packages through their `exports` map /
  built declarations instead. Source-mapped `paths` are only allowed in `noEmit`
  typecheck configs.
- **Stray build artifacts are guarded** — `scripts/stray-artifacts-guard.mjs`
  (CI, after the lint-and-typecheck builds) fails on untracked declaration/JS files
  appearing in any `src/` tree. If the guard trips, fix the emitting build step, then
  `git clean` the files (#923). A prototype tree that a plan creates under
  `docs/plans/prototypes` pins its own TypeScript 5 and is exempt.
