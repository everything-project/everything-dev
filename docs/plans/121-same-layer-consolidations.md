# Plan 121: One home per same-layer guarantee — consolidations

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 4e01e0d15..HEAD -- host/tests/e2e packages/everything-dev/tests packages/every-plugin/tests ui/src`
> On any mismatch with the excerpts below, STOP.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: LOW–MED (every item is a merge that keeps each assertion exactly once; the import-migration fold moves a DB-backed test — follow its STOP gates)
- **Depends on**: none (independent; no overlap with 119's deletions)
- **Category**: tests
- **Planned at**: commit `4e01e0d15`, 2026-12-16
- **Audit origin**: three-suite redundancy audit; items 3 and 4 were recorded in `docs/plans/test-ledger-audit-unit-2026-12.md` (lines 65, 98) and never executed

## Why this matters

Six guarantees are pinned two or three times at the same layer, in parallel
files with duplicated fixtures. Same-layer duplicates do not add evidence;
they add edit sites where a behavior change must land twice or the suite lies.
Each consolidation keeps the strongest copy and gives the guarantee exactly one
home.

## Current state

1. **host/tests/e2e/runtime-remote.spec.ts** — header (lines 1-7) declares it a
   local-only diagnostic, deliberately unwired from CI (ADR 0009-era review);
   hydrates against PUBLISHED remote bundles; runs via
   `pnpm --filter host test:e2e`. Four of its tests re-pin what the CI-wired
   vitest integration suite already owns:
   - `spec.ts:56` "keeps assets and api reachable from the browser" ↔
     `host/tests/integration/runtime-remote.test.ts:51` and `:82`
   - `spec.ts:99` "paints the remote ui through the local host" (`__RUNTIME_CONFIG__` shape, remoteEntry, root children) ↔ `:65`
   Both suites share `host/tests/helpers/runtime-remote.ts`.
   The spec's unique value: `:148` client-side navigation without a document
   reload, `:184` theme toggle after hydration, and the `pageerror`/console
   error collectors in `beforeEach`.
2. **auth-client singleton matrix** —
   `packages/everything-dev/tests/ui/auth-client.test.ts:70-73` ("an explicitly
   provided client still wins on the context") and
   `packages/everything-dev/tests/ui/auth.test.ts:65-69` ("reuses the client
   already on the context") assert the identical
   `authClientFromContext({ authClient: composed }).toBe(composed)`. Within
   `auth-client.test.ts` itself, `:76-92` ("the browser mint honors the first
   caller's runtime config and nonce (#1144)") and `:94-108` ("first caller
   wins — a later context cannot re-mint or reshape the singleton") both assert
   one mint + first caller's baseURL + nonce passthrough. `:61-68` and
   `auth.test.ts:77-83` overlap on empty-context derivation.
3. **import-migration-chain** —
   `packages/everything-dev/tests/integration/import-migration-chain.test.ts`
   (156 lines): one test (`:113-155`) asserting `migrationReconciliation.kept/appended`
   with renumbered tags through `importWorkspace(..., { yes: true })`, plus
   ~90 lines of fixture builders (`writeTree`, `journalFor`, `makeChild`,
   `makeUpstream`) duplicated from
   `packages/everything-dev/tests/integration/import.workspace.test.ts`, which
   already pins the dry-run report (`:187-202`) and the `--yes` apply
   (`:247-284`). The migration-chain file's unique value is `:141-154`: running
   the renumbered chain through real PGlite `runMigrations` + `detectDrift`
   ("applies cleanly, drift healthy").
4. **upgrade-catalog-drift** —
   `packages/everything-dev/tests/unit/upgrade-catalog-drift.test.ts:15-47`
   (4 tests over `diffCatalogEntries`) vs
   `packages/everything-dev/tests/unit/upgrade-migration.test.ts:38-66`
   (3 tests, same function, same layer): `:26` ≡ `:50` (additive entries),
   `:35` ≡ `:39` (version-move drift), `:44` ≡ `:58` (framework-package
   exclusion). Unique value: the `driftAlarm(updates)` classification asserts
   (`:16,24,33,41`).
5. **use-switch-organization** —
   `ui/src/components/layout/use-switch-organization.test.ts:89-101` (test 2)
   re-asserts the `invalidateQueries({ queryKey: ["organizations"] … })` call
   already asserted in test 1 (`:70-77`); both re-pin through a captured
   `useMutation` mock what `ui/src/lib/workspace-synchronization.test.ts:19-52`
   already pins against a **real QueryClient** (cache replacement, invalidation
   order, single router invalidate) — the hook now delegates to that module
   (`use-switch-organization.ts:11-16`).
   `ui/src/lib/workspace-synchronization.test.ts:1` sets
   `// @vitest-environment jsdom` while rendering nothing (QueryObserver only —
   no React, no DOM).
6. **bulletin/markdown overlap** —
   `ui/src/components/bulletin.test.tsx:18-24` ("escapes hostile markdown
   content") re-pins the sanitize guarantee owned by
   `ui/src/components/markdown.test.tsx:17-24` (Bulletin delegates to Markdown →
   rehype-sanitize). `ui/src/components/markdown.test.tsx:31-36` ("applies
   compact spacing for the compact variant") asserts Tailwind class constants
   (`text-3xl`/`text-lg`) — the styling brittleness `docs/agents/testing.md`
   forbids ("tolerant in styling, strict in data"). `bulletin.test.tsx:13-16`
   (blank-content guard) is early-return logic.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| everything-dev unit | `pnpm --filter everything-dev run test:unit` | all pass |
| everything-dev integration | `pnpm --filter everything-dev run test:integration` | all pass |
| ui suite | `pnpm --filter ui test` | all pass |
| host vitest | `pnpm --filter host test` | all pass |
| host e2e (local diagnostic; needs a published-bundle scenario or `BOS_RUNTIME_REMOTE_ALLOW_STALE_TRAIN=1`) | `pnpm --filter host test:e2e` | specs pass or skip per the header's gate |
| Typecheck | `pnpm run typecheck` | exit 0 |

## Scope

**In scope**:
- `host/tests/e2e/runtime-remote.spec.ts`
- `packages/everything-dev/tests/ui/auth-client.test.ts`, `packages/everything-dev/tests/ui/auth.test.ts`
- `packages/everything-dev/tests/integration/import-migration-chain.test.ts` (delete), `import.workspace.test.ts` (receive the unique tail)
- `packages/everything-dev/tests/unit/upgrade-catalog-drift.test.ts` (delete), `upgrade-migration.test.ts` (receive driftAlarm asserts)
- `ui/src/components/layout/use-switch-organization.test.ts`, `ui/src/lib/workspace-synchronization.test.ts`
- `ui/src/components/bulletin.test.tsx`, `ui/src/components/markdown.test.tsx`

**Out of scope**:
- The source modules under test (`use-switch-organization.ts`,
  `workspace-synchronization.ts`, Markdown/Bulletin components) — extraction
  of renderer-free modules is plan 122's territory.
- Regression specs (plan 118), host integration suites (they are the winners
  here).

## Git workflow

- Branch: `advisor/121-same-layer-consolidations`
- Commit style: `test(<scope>): fold <dup> into <survivor> — one home per guarantee`
- One commit per numbered item. Do NOT push unless instructed.

## Steps

### Step 0: Ledger gate

`grep -rnE 'runtime-remote.spec|auth.test|import-migration-chain|upgrade-catalog-drift|use-switch-organization|workspace-synchronization|bulletin.test|markdown.test' docs/agents/guarantees.md docs/agents/testing.md`
→ expect no direct citations of the files being deleted or trimmed. The
ledger's "Composes and boots" row cites `packages/everything-dev/tests/ui/*`
broadly — merges keep all cited assertions, so that row is satisfied. A direct
citation of a to-be-deleted file = STOP.

### Step 1: Trim runtime-remote.spec.ts to its unique journeys

Delete tests at `:56` and `:99`. Keep the `beforeEach` collectors and the
`:148` navigation and `:184` theme tests. Add a one-line comment above the
remaining tests: server-surface guarantees live in
`host/tests/integration/runtime-remote.test.ts`; hydration journeys here.

**Verify**: `pnpm --filter host test` → all pass (the vitest suite is
untouched); `pnpm --filter host test:e2e` → the remaining specs pass under the
header's local gate (or skip per its train check).

### Step 2: Fold the auth-client matrix

Move `auth.test.ts`'s `authClientFromContext` describes into
`auth-client.test.ts` (which owns the jsdom + module-reset harness), skipping
assertions already present there:
- the `:65-69` "reuses the client already on the context" body → drop (identical
  to `auth-client.test.ts:70-73`);
- the `:77-83` empty-context derivation → keep only if it asserts anything
  `:61-68` does not; otherwise drop;
- delete the general "first caller wins" copy (`:94-108`'s duplicate general
  form) but **keep the #1144 incident test** (`:76-92`) — it names the issue;
  per testing.md, incident-named tests are the pin.
`auth.test.ts` keeps its non-auth-client tests (if any remain after the fold —
inspect before deleting the file; only delete it if empty).

**Verify**: `pnpm --filter everything-dev exec vitest run tests/ui/auth-client.test.ts tests/ui/auth.test.ts`
→ pass; `grep -c 'toBe(composed)' packages/everything-dev/tests/ui/auth-client.test.ts`
→ exactly 1.

### Step 3: Fold import-migration-chain into import.workspace.test.ts

Move the unique tail — the renumbered chain through real `runMigrations` +
`detectDrift` (source `:141-154`) — into `import.workspace.test.ts` as a new
test beside its `--yes` apply test (`:247-284`), reusing that file's existing
fixture builders instead of copying new ones. Then delete
`import-migration-chain.test.ts` entirely (its report assertions are already
pinned at `:187-202`/`:247-284`).

**Verify**: `pnpm --filter everything-dev run test:integration` → all pass,
including the moved migration/drift test (grep its name to confirm it ran:
`pnpm --filter everything-dev exec vitest run tests/integration/import.workspace.test.ts --reporter=verbose | grep -i migration`).

### Step 4: Fold upgrade-catalog-drift into upgrade-migration

Move the `driftAlarm(updates)` assertions (source `:16,24,33,41` — the unique
value) into `upgrade-migration.test.ts`'s `diffCatalogEntries` describe, then
delete `upgrade-catalog-drift.test.ts`. The three diff-shape tests are
already pinned there (`:50`, `:39`, `:58`) — do not re-add them.

**Verify**: `pnpm --filter everything-dev exec vitest run tests/unit/upgrade-migration.test.ts`
→ pass; `grep -c driftAlarm packages/everything-dev/tests/unit/upgrade-migration.test.ts`
→ ≥ 2 (moved asserts present).

### Step 5: Collapse use-switch-organization to the hook's own surface

In `use-switch-organization.test.ts`: keep ONE test asserting the hook's unique
surface — the auth-client `setActive` call shape, its ordering against
`setActiveTeam`, and the error→toast path (currently split across tests 1-2).
Delete the duplicated `invalidateQueries` synchronization asserts (they belong
to `workspace-synchronization.test.ts`, which pins them against a real
QueryClient). Remove the `// @vitest-environment jsdom` directive from
`workspace-synchronization.test.ts` (nothing renders; QueryObserver works in
node).

**Verify**: `pnpm --filter ui test` → all pass. If removing the jsdom
directive breaks the file (an accidental DOM dependency), STOP and report —
that would mean the "renders nothing" premise is wrong.

### Step 6: Trim bulletin/markdown overlap

- Delete `markdown.test.tsx:31-36` (the `text-3xl`/`text-lg` class-constant
  test).
- Delete `bulletin.test.tsx:18-24` ("escapes hostile markdown content") —
  `markdown.test.tsx:17-24` owns the sanitize guarantee. Keep markdown's
  render/escape/`javascript:`-blocking tests.
- For `bulletin.test.tsx:13-16` (blank guard): if the guard is an inline
  conditional in the component (not an exported function), delete the test and
  note the guard is trivial composition; if it IS exported, move the assertion
  to a node unit test beside the module. Do not extract a new module for it
  (that is plan 122's call, and it declined this one as too small).

**Verify**: `pnpm --filter ui test` → all pass;
`grep -n 'text-3xl' ui/src/components/markdown.test.tsx` → no matches.

## Test plan

No new test files. Every consolidation is a move/trim; the verification greps
are the assertions that nothing vanished.

## Done criteria

- [ ] `grep -c 'toBe(composed)' packages/everything-dev/tests/ui/auth-client.test.ts` → 1
- [ ] `test -f packages/everything-dev/tests/integration/import-migration-chain.test.ts` → fails (gone); the moved migration/drift test runs green in import.workspace.test.ts
- [ ] `test -f packages/everything-dev/tests/unit/upgrade-catalog-drift.test.ts` → fails (gone); driftAlarm asserts live in upgrade-migration.test.ts
- [ ] `grep -n 'text-3xl\|text-lg' ui/src/components/markdown.test.tsx` → no matches
- [ ] `ui test` + `everything-dev test:unit` + `test:integration` + `host test` all exit 0
- [ ] No files outside the in-scope list modified
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- Ledger gate hits a direct citation of a deleted file.
- `workspace-synchronization.test.ts` fails without jsdom (the "renders
  nothing" premise is false) — restore the directive and report.
- The import-migration tail does not run green in its new home (fixture
  builders diverged) — report the divergence; do not rewrite fixtures here.
- `runtime-remote.spec.ts`'s local gate (published-train check) blocks running
  the trimmed spec on this machine — rely on `host test` green + report; the
  e2e spec is CI-unwired by decision.

## Maintenance notes

- Items 3 and 4 close findings recorded in
  `docs/plans/test-ledger-audit-unit-2026-12.md` (lines 65, 98) — note closure
  there after landing.
- After Step 2, `auth-client.test.ts` is the single home for the auth-client
  singleton/mint contract; new behavior changes land there once.
- Reviewer scrutiny: Step 1 — confirm the two deleted e2e tests really are
  CI-covered by the vitest suite (`host/tests/integration/runtime-remote.test.ts`
  runs in the path-gated `host-tests` CI job).
