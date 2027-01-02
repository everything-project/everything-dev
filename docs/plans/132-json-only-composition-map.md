# Plan 132: The composition map is JSON-only — drop the generated TS view

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the STOP conditions occurs, stop and report — do
> not improvise. When done, update the status row for this plan in
> `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat ed79d7cb6..HEAD -- packages/everything-dev/src/services/codegen/ ui/src/routes/__root.tsx ui/src/lib/composition-map.gen.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code; on a mismatch, STOP.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: LOW
- **Depends on**: none
- **Category**: tech-debt
- **Planned at**: commit `ed79d7cb6`, 2027-01-01

## Why this matters

The composition map's genuine value is a machine-readable **facts** file:
`.bos/generated/composition-map.json` is read by agents (`jq` lookups per
`docs/agents/composition-map.md`), the dev route-tree guard, and lock drift
checks. The **typed TS mirror** (`ui/src/lib/composition-map.gen.ts`) buys
almost nothing: its exports have exactly one consumer — the devtools inspection
panel in `__root.tsx` — and `RemotePath` is consumed nowhere at all. Meanwhile
the TS emission drags a schema, a `renderTypeScript` renderer, dual
strict/warn modes, `BOS_MAP_ALLOW_UNRESOLVED`, and `restoreRegressedOwners`
staleness machinery through the generator. Dropping the TS slice deletes code
whose only consumer is a dev panel that can read JSON like any agent does.

This is the first application of the "the map, not the type" doctrine: keep
machine-readable facts + thin typed helpers; never patch generated files to
satisfy the typechecker. (Companion: [133](./133-generator-native-composed-routes.md)
removes the route-tree widening under the same doctrine.)

## Current state

- `packages/everything-dev/src/services/codegen/composition-map.ts` (1,043 LOC)
  — generates both artifacts. The TS renderer and its hardening:
  - `composition-map.ts:875-882` — strict/warn dual mode for the TS slice
  - `composition-map.ts:698, 869-882` — `BOS_MAP_ALLOW_UNRESOLVED` escape
  - `composition-map.ts:887-896, 1017+` — `restoreRegressedOwners` (keep
    previous route set when a plugin ui was unreachable)
- `packages/everything-dev/src/services/codegen/composition-map-schema.ts`
  (134 LOC) — Zod schema for the JSON map (KEEP — the JSON stays).
- `ui/src/lib/composition-map.gen.ts` — the generated TS view. Consumers
  (verify with the grep below before starting):
  - `ui/src/routes/__root.tsx:39, 227-238` — assembles `RUNTIME_SOURCES` /
    `RUNTIME_BACKENDS` / `REMOTE_ROUTES` / `RUNTIME_MOUNTS` / `SHADOWED_ROUTES`
    into a `compositionMap` object passed to `HostSurface` (devtools panel,
    dev-gated at `__root.tsx:200`)
  - `REMOTE_ROUTES` / `RemotePath`: no other consumers in ui/host/packages.
- `packages/everything-dev/tests/unit/composition-map.test.ts` (894 LOC) —
  includes assertions over the TS-rendered output.

Repo conventions: no code comments in implementation; semantic Tailwind only;
Effect-native handlers. The codegen service style is exemplified in
`packages/everything-dev/src/services/codegen/artifacts.ts`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Framework tests | `pnpm run test:framework` | all pass |
| Build train (after touching every-plugin/everything-dev) | `pnpm run build everything-dev` | exit 0 |

## Scope

**In scope**:
- `packages/everything-dev/src/services/codegen/composition-map.ts` — remove the TS-emission path
- `ui/src/routes/__root.tsx` — devtools panel reads the JSON map instead
- `ui/src/lib/` — a small typed loader for the JSON (e.g. `composition-map-loader.ts`)
- `packages/everything-dev/tests/unit/composition-map.test.ts` — drop TS-output assertions
- `docs/agents/composition-map.md` — update the artifact table (remove the `.gen.ts` row)

**Out of scope** (do NOT touch):
- `composition-map.json` generation and its schema — load-bearing, stays byte-compatible
- `route-tree-composed.ts` and the route-tree widening — that is plan 133
- The `HostSurface` component itself (`packages/everything-dev/src/ui/**`) — only its *input* changes
- `BOS_MAP_ALLOW_UNRESOLVED` behavior for the **JSON** artifact (the env flag stays, now applying to JSON generation only)

## Git workflow

- Branch: `advisor/132-json-only-map`
- Commit per step; conventional commits (e.g. `refactor(codegen): drop composition-map TS emission`)
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Add the JSON loader for the devtools panel

Create `ui/src/lib/composition-map-loader.ts`: an async (or build-time-inlined)
loader that fetches/reads `.bos/generated/composition-map.json` at the same
point `__root.tsx` currently receives the generated object, typed loosely
(`Record<string, unknown>` fields narrowed at the panel boundary). Note: in dev
the file exists on disk; for builds, check how `__root.tsx` gets the generated
module today (bundled import). If the JSON is not bundle-resolvable, emit the
map into `ui/src/lib/` as a plain `.json` import instead of a `.gen.ts` module —
a data file, zero code generation.

**Verify**: `pnpm run typecheck` → exit 0.

### Step 2: Switch `__root.tsx` to the loader

Replace the generated-module import (`__root.tsx:39`) and the assembly block
(`__root.tsx:227-238`) with the loader's output. The `HostSurface` prop shape
must be unchanged — adapt in the loader, not in `HostSurface`.

**Verify**: `pnpm run typecheck` → exit 0; `bos dev` boot renders, devtools panel opens and shows routes/backends.

### Step 3: Delete the TS emission from the generator

Remove from `composition-map.ts`: the `renderTypeScript` path, the strict/warn
branching used only for TS output, `restoreRegressedOwners`, and the TS-side
`BOS_MAP_ALLOW_UNRESOLVED` handling (keep the flag for JSON unresolved-source
recording). Keep the JSON writer exactly as-is.

**Verify**: `pnpm run typecheck` && `pnpm run lint` → both exit 0.

### Step 4: Drop the generated file + update tests and docs

- Delete `ui/src/lib/composition-map.gen.ts` from disk and from every
  generation entrypoint (`composition-map.ts` artifact list,
  `manifest-refresh.ts` if it references it, `.gitignore` entries).
- Trim `composition-map.test.ts` to JSON-only assertions.
- Update `docs/agents/composition-map.md` (artifact table row, "typed module
  needs a local core ui" paragraph) and `docs/adr/` if any ADR cites the
  `.gen.ts` (grep `composition-map.gen` across `docs/`).

**Verify**: `pnpm run test:framework` → all pass; `grep -rn "composition-map.gen" --include="*.ts" --include="*.md" .` (excluding `.bos/`, `node_modules/`) → no hits.

## Test plan

- Existing `composition-map.test.ts` continues to pin the JSON shape.
- Add one test: the loader returns the panel-expected fields from a fixture JSON
  (pattern: `packages/everything-dev/tests/unit/composition-map.test.ts` fixtures).

## Maintenance note

Future changes to the map's JSON shape now have one consumer surface (agents +
the panel). Watch review for anyone re-adding a generated TS mirror — the
doctrine (facts + helpers, no generated code) is the decision this plan records.

## STOP conditions

- If `HostSurface`'s input typing cannot be satisfied from JSON without
  re-creating a code-generated type (i.e. the panel demands literal unions),
  STOP and report — that would mean the widening dependency is deeper than audited.
- If `REMOTE_ROUTES`/`RemotePath` gain a new consumer between planning and
  execution, STOP and report.
