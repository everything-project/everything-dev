# Plan 119: Delete byte-identical, dead, and weaker-twin tests

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 4e01e0d15..HEAD -- host/tests ui/src packages/everything-dev/tests/unit packages/every-plugin/tests`
> Compare any changed in-scope file against the "Current state" excerpts; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW (every deletion has a surviving copy of the same assertions, or no importer at all)
- **Depends on**: none
- **Category**: tests
- **Planned at**: commit `4e01e0d15`, 2026-12-16
- **Audit origin**: three-suite redundancy audit + prior audit
  `docs/plans/test-ledger-audit-unit-2026-12.md` (items 1, 4, 6 below were
  recorded there and never executed — this plan executes them)

## Why this matters

Seven test files/blocks assert nothing their sibling doesn't already assert:
two are byte-identical copies, one pins a dead module, two are strictly weaker
twins of stronger same-layer tests, one re-asserts fixture constants twice, and
one pins compiled i18n string literals. Each is maintenance surface where an
edit must land twice or the suite lies. All are safe: the stronger or only-alive
copy survives in every case.

## Current state

1. **`packages/everything-dev/tests/unit/seed-config.test.ts`** (99 lines) —
   the entire file (shared `seedBlock` fixture + all 6 tests of the "seed
   config surface" describe) is **byte-identical** to
   `packages/everything-dev/tests/unit/seed-phase.test.ts:33-116`
   (verified by `diff` at plan time; the prior audit
   `test-ledger-audit-unit-2026-12.md:72,386` reached the same verdict).
   Both files import the same four modules (`descriptor/schema`,
   `descriptor/resolve`, `resolution/merge`, `resolution/parse`).
2. **`host/tests/unit/security-rate-limit.test.ts:7-20`** — describe
   `"rate limit skips (#634)"` + its two tests appear near-verbatim inside
   `host/tests/unit/security-agent-bucket.test.ts:12-25` (diff: only the
   `ctxOf` helper signature differs). The bucket file additionally owns the
   agent-surface tests, so it is the keeper.
3. **`ui/src/lib/slug.ts` + `ui/src/lib/slug.test.ts`** (6 tests) — zero
   importers in `ui/src` (verified: no `@/lib/slug` import outside the module
   and its test; the only live repo usage is
   `plugins/auth/ui/src/routes/_authenticated/orgs/new.tsx:10`, which imports
   the auth plugin's **own** copy at `plugins/auth/ui/src/lib/slug.ts` — the
   two copies differ only in a doc comment).
4. **`packages/every-plugin/tests/integration/mf-loading.test.ts:45-59`** —
   "should handle invalid plugin ID gracefully" asserts `error.pluginId` +
   `error.operation === "validate-plugin-id"`.
   `packages/every-plugin/tests/integration/error-handling.test.ts:88-99`
   asserts the same contract **plus** `toBeInstanceOf(PluginRuntimeError)`,
   `classifyPluginFailure(error).retryable`, and the cause message — a strict
   superset at the same tier.
5. **`packages/every-plugin/tests/unit/plugin-lifecycle.test.ts:29` and `:43`**
   — "should handle complete plugin lifecycle" and "should handle usePlugin
   convenience method" both call `runtime.usePlugin("test-plugin",
   TEST_CONFIG)` and assert the identical 9-assertion list; the second adds
   only `typeof result.router === "object"`. They are runtime-identical twins.
6. **`packages/everything-dev/tests/unit/image-deploy.test.ts:388-400` and
   `:467-478`** — two identically-named "fails loudly when the railway CLI is
   missing" tests in two describes (`deployImageToRailway` vs
   `repointServiceSource`), near-identical bodies (mock `railway --version` →
   ENOENT, expect "Railway CLI not found"), pinning one shared preflight.
7. **`ui/src/i18n/catalogs.test.ts`** — `:14-19` asserts exact compiled strings
   for `landing.title` in es/fr/zh and `:30-35` asserts argument-token arrays
   for three sampled keys; both restate the catalog source data (the catalogs
   are the fixtures). The genuine invariants are `:5-13` (every key truthy in
   every locale) and `:20-25` (label map keys = locales).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| everything-dev unit suite | `pnpm --filter everything-dev run test:unit` | all pass |
| every-plugin unit | `pnpm --filter every-plugin run test:unit` | all pass |
| every-plugin integration | `pnpm --filter every-plugin run test:integration` | all pass (builds the test fixture first) |
| ui suite | `pnpm --filter ui test` | all pass |
| host suite | `pnpm --filter host test` | all pass |
| Typecheck | `pnpm run typecheck` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `packages/everything-dev/tests/unit/seed-config.test.ts` (delete)
- `host/tests/unit/security-rate-limit.test.ts` (delete)
- `ui/src/lib/slug.ts`, `ui/src/lib/slug.test.ts` (delete)
- `packages/every-plugin/tests/integration/mf-loading.test.ts` (delete one test)
- `packages/every-plugin/tests/unit/plugin-lifecycle.test.ts` (merge two tests)
- `packages/everything-dev/tests/unit/image-deploy.test.ts` (merge two tests)
- `ui/src/i18n/catalogs.test.ts` (trim two literal-copy tests)

**Out of scope** (do NOT touch):
- `plugins/auth/ui/src/lib/slug.ts` — the alive copy; the auth plugin owns it.
- `packages/everything-dev/tests/unit/seed-phase.test.ts` — the surviving copy
  of the seed block.
- `host/tests/unit/security-agent-bucket.test.ts` — the surviving copy.
- `packages/every-plugin/tests/integration/error-handling.test.ts` — the
  stronger twin (its internal consolidation is plan 123's maintainer-call
  territory).
- Any spec under `tests/regression/` — plan 125's territory.

## Git workflow

- Branch: `advisor/119-safe-test-deletions`
- Commit style: `test(<scope>): delete <thing> — byte-identical/duplicate of <survivor>`
- One commit per numbered item. Do NOT push unless instructed.

## Steps

Each item: verify the premise, cut, verify the suite.

### Step 0: Ledger gate

`grep -rnE 'seed-config|security-rate-limit|lib/slug|mf-loading|plugin-lifecycle|image-deploy|catalogs.test' docs/agents/guarantees.md docs/agents/testing.md`
— expect no matches (none of these files is ledger evidence). A hit = STOP.

### Step 1: Delete `seed-config.test.ts`

First re-verify the byte-identity premise:
`diff <(sed -n '16,99p' packages/everything-dev/tests/unit/seed-config.test.ts) <(sed -n '33,116p' packages/everything-dev/tests/unit/seed-phase.test.ts)`
→ empty output. Then `git rm packages/everything-dev/tests/unit/seed-config.test.ts`.

**Verify**: `pnpm --filter everything-dev run test:unit` → all pass, file count
drops by 1.

### Step 2: Delete `host/tests/unit/security-rate-limit.test.ts`

Re-verify: `grep -n 'rate limit skips (#634)' host/tests/unit/security-agent-bucket.test.ts`
→ present. Then `git rm host/tests/unit/security-rate-limit.test.ts`.

**Verify**: `pnpm --filter host test` → all pass.

### Step 3: Delete the dead ui slug module + its tests

Re-verify zero importers:
`grep -rn "lib/slug" ui/src --include='*.ts*' | grep -v 'lib/slug.ts:\|lib/slug.test.ts'`
→ empty. Then `git rm ui/src/lib/slug.ts ui/src/lib/slug.test.ts`.

**Verify**: `pnpm --filter ui test` → all pass; `pnpm run typecheck` → exit 0.

### Step 4: Delete the weaker invalid-plugin-ID test

In `packages/every-plugin/tests/integration/mf-loading.test.ts`, delete the
`"should handle invalid plugin ID gracefully"` test (lines ~45-59) — keep the
file's other lifecycle tests. Confirm the stronger twin still exists:
`grep -n "not found in registry" packages/every-plugin/tests/integration/error-handling.test.ts`
→ present.

**Verify**: `pnpm --filter every-plugin run test:integration` → all pass.

### Step 5: Merge the plugin-lifecycle twins

In `packages/every-plugin/tests/unit/plugin-lifecycle.test.ts`, delete the
second twin ("should handle usePlugin convenience method", ~line 43) and move
its one extra assert (`expect(typeof result.router).toBe("object")`) into the
first test's assertion list.

**Verify**: `pnpm --filter every-plugin run test:unit` → all pass.

### Step 6: Merge the railway-preflight duplicates

In `packages/everything-dev/tests/unit/image-deploy.test.ts`, keep the
`deployImageToRailway` copy (lines ~388-400) and reduce the
`repointServiceSource` copy (~467-478) to a single assertion that the same
error surfaces through that entry point — or, if the two entries genuinely
share one preflight helper, extract nothing and keep just one test. Do not
restructure the describes.

**Verify**: `pnpm --filter everything-dev run test:unit` → all pass; the string
"Railway CLI not found" is still asserted exactly once in the file
(`grep -c 'Railway CLI not found' ...` → 1).

### Step 7: Trim the catalogs literal-copy tests

In `ui/src/i18n/catalogs.test.ts`: delete the `:14-19` exact-string test and
the `:30-35` token-array test; add ONE small pipeline probe in their place —
one locale, one interpolated key, asserting the compiled string contains the
interpolation placeholder — so the Lingui compile pipeline stays smoke-pinned
without pinning copy. Keep `:5-13` and `:20-25` untouched.

**Verify**: `pnpm --filter ui test` → all pass.

## Test plan

No new tests (the surviving copies are the tests). The one exception is the
single catalogs pipeline probe in Step 7, modeled on the deleted `:30-35`
test's structure.

## Done criteria

- [ ] `test -f packages/everything-dev/tests/unit/seed-config.test.ts` → fails (gone)
- [ ] `test -f host/tests/unit/security-rate-limit.test.ts` → fails
- [ ] `test -f ui/src/lib/slug.ts` → fails
- [ ] `pnpm --filter everything-dev run test:unit && pnpm --filter every-plugin run test:unit && pnpm --filter every-plugin run test:integration && pnpm --filter ui test && pnpm --filter host test` → all exit 0
- [ ] `pnpm run typecheck` exits 0
- [ ] No files outside the in-scope list modified
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- Step 0's ledger grep hits — a cited file needs a maintainer decision.
- A "byte-identical" or "zero importers" premise fails on re-verification
  (code drifted) — report the drift, don't improvise a partial deletion.
- A surviving-copy suite goes red after a deletion for reasons the deleted
  test plausibly explains (hidden import chain) — restore the file from git
  and report.

## Maintenance notes

- Items 1, 4, 6 were recorded in `docs/plans/test-ledger-audit-unit-2026-12.md`
  and never executed; this plan is their execution. After landing, note the
  closure in that file's queue if it tracks one.
- The auth plugin's `slug.ts` diverging from the deleted ui copy by one doc
  comment is a latent two-copy drift; if a framework-wide slug utility is ever
  wanted, that's new framework work, not this plan.
- Reviewer scrutiny: Step 5's merged test — confirm the router-type assert
  actually moved rather than vanished.
