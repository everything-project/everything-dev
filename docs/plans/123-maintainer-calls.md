# Plan 123: Maintainer-call decisions — four evidence questions the audit cannot answer alone

> **Executor instructions**: This plan is **decision-gated**: each item has a
> Decision field the maintainer fills (or has filled) before its steps run.
> If a Decision still reads `PENDING`, do not execute that item — collect the
> item's context into a short message for the maintainer and move on. When
> done, update the status row for this plan in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 4e01e0d15..HEAD -- packages/every-plugin/tests packages/everything-dev/src/services/deploy packages/everything-dev/tests/unit/integrity.test.ts api/tests plugins/_template docs/agents/guarantees.md`
> On any mismatch with the excerpts below, treat that item as needing re-verification.

## Status

- **Priority**: P2
- **Effort**: S (item 1) / M–L (item 3) / S each (items 2, 4)
- **Risk**: MED (items 1–2 touch published surfaces; item 3 trims plugin suites)
- **Depends on**: none
- **Category**: tests / docs
- **Planned at**: commit `4e01e0d15`, 2026-12-16

## Why this matters

Four audit findings are verified as *facts* but their *disposition* is a
maintainer call: published-surface retirement, error-suite shape, permission
evidence pruning, and scaffold pedagogy. One companion defect needs no
decision and is executed unconditionally: the guarantee ledger's auth row
describes the exhaustive permission matrix as pending while it exists.

## Current state (per item)

### Item 1: every-plugin error-suite shape

- `packages/every-plugin/tests/unit/plugin-lifecycle.test.ts:59-85` —
  invalid-key and connection-fail init errors wrapped as `PluginRuntimeError`
  with `operation: "initialize-plugin"` (unit layer — the wrapper contract's
  natural home).
- `packages/every-plugin/tests/integration/error-handling.test.ts:13-60` — the
  same two fixture-triggered errors re-asserted at the integration layer
  (fixture hard-codes `"invalid-key"` → "Invalid API key format",
  `"connection-fail"` → "Failed to connect" at
  `fixtures/test-plugin/src/index.ts:52-62`); `classifyPluginFailure` verdicts
  already unit-pinned at `tests/unit/error-handling.test.ts:126-141`.
- `error-handling.test.ts:102-224` — "oRPC Errors" describe: 5 tests asserting
  exact fixture-defined payload constants (`apiKeyProvided: true`,
  `retryAfter: 60`, `requiredPermissions: ["read:data"]`…) that restate
  `fixtures/test-plugin/src/index.ts:167-199` — testing the fixture, not the
  framework.

**Decision: PENDING**
- Option A (recommended): keep ONE integration invalid-key test (proves the
  wrap survives real module federation over the wire); collapse the five
  `throwError` payload tests into ONE generic propagation test asserting code +
  data pass-through without fixture constants. Unit stays the wrapper/classifier
  contract's home.
- Option B: keep as-is (the fixture constants double as fixture-drift guards).

### Item 2: `computeSriHashForUrl` — dead in-repo, published

- `packages/everything-dev/src/services/deploy/integrity.ts:72` — exported via
  the public subpath `./deploy/integrity`; **zero callers** in the monorepo
  (host consumes `verifySriForUrl`/`resolveEntryUrl`/`IntegrityRegistry` —
  `host/src/services/federation/loader.ts:3`, `host/src/services/tenant-runtime.ts:8`,
  `host/src/services/plugins.ts:18`). Remaining mentions are tests
  (`packages/everything-dev/tests/unit/integrity.test.ts:24,56` — 2 of the
  file's 4 tests) and a negative-assertion fixture string
  (`tests/unit/upgrade-audit/retire-zephyr.test.ts:35,105`). The export is
  listed in the public-surface snapshot
  (`tests/unit/__snapshots__/public-surface.test.ts.snap:482`).

**Decision: PENDING**
- Option A (recommended): retire — delete the export, its 2 tests, and the
  snapshot row in one PR; **requires a changeset** (`pnpm run changeset`,
  everything-dev, removal of a published export) and regenerating the
  public-surface snapshot per its test's documented workflow.
- Option B: keep as public API — rename the 2 tests to state they pin the
  public surface only (no in-repo consumer).

### Item 3: permission-evidence pruning + the stale ledger row

- `api/tests/permission-matrix.test.ts` (15 tests, helpers under
  `api/tests/permission-matrix/`) mounts the composed router (auth + proposals +
  votes + registry) and walks the whole principal × procedure surface
  exhaustively.
- Plugin integration files additionally carry sampled pure-permission refusals
  the matrix covers exhaustively — e.g.
  `plugins/auth/tests/integration/admin-organizations.test.ts:31` ("rejects
  anonymous and non-admin callers"),
  `plugins/auth/tests/integration/permissions.test.ts:62-94`. The same files
  also pin *richer* semantics the matrix cannot (capacity limits, email
  visibility, idempotency) — only the pure refusal samples are candidates.
- `docs/agents/guarantees.md:42` — the Auth row currently says "the exhaustive
  matrix is #1374 (pending); until it lands the permission claim is the suite's
  samples, not a guarantee" — **stale**: the matrix exists and runs in CI
  (`ui-api-tests` job runs `pnpm --filter api test`).

**Step 3a — execute unconditionally (no decision needed):** correct the ledger
row to cite `api/tests/permission-matrix.test.ts` as the exhaustive permission
evidence, dropping the "pending" clause. This upgrades the auth permission
claim from "samples" to a guarantee — it is the honest statement of what
already runs.

**Decision (for the pruning itself): PENDING**
- Option A (recommended): per-file pass over `plugins/auth/tests/integration/` —
  strip only pure refusal assertions where the matrix probe is strictly
  stronger; keep every behavioral/semantic assertion. M–L effort, MED risk.
- Option B: keep the samples (defense in depth at the cost of double pins).

### Item 4: `_template` two-layer CRUD pedagogy

- `plugins/_template/tests/unit/things-service.test.ts` pins ThingsService
  create/conflict against PGlite;
  `plugins/_template/tests/integration/plugin.test.ts:7-30` re-pins
  create/read/list/delete + the CONFLICT error shape through the oRPC client.
- The template ships to every `bos init` child as the scaffold lesson.

**Decision: PENDING**
- Option A (recommended): keep both layers and state why — add one comment line
  to each file: the unit pins service semantics; the integration pins the oRPC
  error-shape contract, and that pairing is the lesson (testing.md assigns
  error shapes to the integration tier). No deletion.
- Option B: drop the unit's conflict-path duplicate as redundant.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| every-plugin suites | `pnpm --filter every-plugin run test:unit && pnpm --filter every-plugin run test:integration` | all pass |
| api suite (matrix) | `pnpm --filter api test` | all pass |
| docs link check (ledger edit) | `pnpm run docs:check` | exit 0 |
| everything-dev unit (integrity snapshot) | `pnpm --filter everything-dev run test:unit` | all pass (after snapshot regen if Item 2A) |
| Typecheck | `pnpm run typecheck` | exit 0 |

## Scope

**In scope** (only after the corresponding Decision is filled):
- Item 1: `packages/every-plugin/tests/integration/error-handling.test.ts`
- Item 2A: `packages/everything-dev/src/services/deploy/integrity.ts`,
  `packages/everything-dev/tests/unit/integrity.test.ts`,
  `packages/everything-dev/tests/unit/__snapshots__/public-surface.test.ts.snap`,
  `.changeset/<new>.md`
- Item 3A: `plugins/auth/tests/integration/*.test.ts` (refusal-sample trims)
- Item 3a (unconditional): `docs/agents/guarantees.md` (Auth row only)
- Item 4: `plugins/_template/tests/unit/things-service.test.ts`,
  `plugins/_template/tests/integration/plugin.test.ts` (comment lines, or the
  Option B trim)

**Out of scope**:
- The matrix itself (`api/tests/permission-matrix*`) — it is the gold standard.
- `host/src/**` — Item 2A deletes an export nothing in host uses; host is
  untouched.
- `fixtures/test-plugin/src/index.ts` — the fixture constants stay; only the
  tests re-asserting them change.

## Git workflow

- Branch: `advisor/123-maintainer-calls`
- Commit style: `test(every-plugin): ...` / `docs(guarantees): ...` per item.
- Item 2A requires a changeset (published export removal). Do NOT push unless
  instructed.

## Steps

### Step 1 (unconditional): Fix the stale ledger row

Edit `docs/agents/guarantees.md` line 42: replace the trailing clause
("per-route permission enforcement is sampled, not exhaustive — the exhaustive
matrix is #1374 (pending); until it lands ... not a guarantee") with a citation
of `api/tests/permission-matrix.test.ts` as the exhaustive per-route permission
evidence (keep the browser-spec citations at the front of the row).

**Verify**: `pnpm run docs:check` → exit 0; `grep -n '1374' docs/agents/guarantees.md`
→ no stale "pending" phrasing remains in that row.

### Step 2: Item 1 (only if Decision ≠ PENDING)

Per Option A: keep `error-handling.test.ts`'s invalid-key integration test;
replace the five `throwError` payload tests with one propagation test asserting
the error code + data survive the wire without fixture-constant literals.

**Verify**: `pnpm --filter every-plugin run test:unit && pnpm --filter every-plugin run test:integration`
→ all pass; the file's oRPC describe has exactly 1 test.

### Step 3: Item 2 (only if Decision = A)

Delete `computeSriHashForUrl` from `integrity.ts`, its two tests from
`integrity.test.ts` (keep the two `verifySriForUrl` tests), remove the snapshot
row, add the changeset. Run the public-surface test's documented regen if the
snapshot test supports an update mode (`pnpm --filter everything-dev exec
vitest run tests/unit/public-surface.test.ts -u` — confirm the flag against the
test file first).

**Verify**: `pnpm --filter everything-dev run test:unit` → all pass;
`grep -rn computeSriHashForUrl packages/ --include='*.ts*'` → only the changeset
mention (or nothing).

### Step 4: Item 3 (only if Decision = A)

Per auth integration file: for each pure refusal assertion, check the matrix
walks the same principal × procedure edge (`api/tests/permission-matrix/walk.ts`);
if strictly stronger, delete the sample; if the local test also pins a
behavioral semantic, trim only the refusal line. Err toward keeping.

**Verify**: `pnpm --filter api test` (matrix still green) and
`pnpm --filter @everything-dev/auth-plugin test` → all pass; count the trimmed
assertions in the PR body.

### Step 5: Item 4 (only if Decision ≠ PENDING)

Option A: add the one-line pedagogy comment to each `_template` test file.
Option B: delete the unit's conflict-path test.

**Verify**: `pnpm --filter @everything-dev/template-plugin test` → all pass
(confirm the filter name from `plugins/_template/package.json` first).

## Test plan

No new tests. Item 2A shrinks the public surface and its snapshot; everything
else trims or annotates.

## Done criteria

- [ ] Step 1 done unconditionally: ledger row cites the matrix; `pnpm run docs:check` green
- [ ] Every item's Decision field reads a real decision (not PENDING) with the
      chosen steps either executed or explicitly deferred
- [ ] All touched suites green per their verification commands
- [ ] If Item 2A: changeset present, snapshot regenerated, `grep` clean
- [ ] No files outside the in-scope list modified
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- A Decision is PENDING — collect context, skip the item, report. Do not choose
  on the maintainer's behalf.
- Item 2A's snapshot regen changes rows OTHER than the `computeSriHashForUrl`
  one — the surface drifted; report.
- Item 3A finds refusal samples asserting edges the matrix does NOT walk —
  keep those and report the gap (it means the matrix is incomplete, which
  contradicts its purpose and matters more than the pruning).

## Maintenance notes

- Item 2A is the only published-surface change in the 118-123 set — it is the
  one that needs a changeset and can wait for a version cut.
- Item 3's ledger correction (Step 1) upgrades the auth permission claim to a
  guarantee; if the matrix later stops running in CI, the row must regress —
  the row and the CI gate are now coupled.
