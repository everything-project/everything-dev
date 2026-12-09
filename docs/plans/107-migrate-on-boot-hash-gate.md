# Plan 107: Measure migrate-on-boot, then gate the no-op run on journal completeness

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat 0e616a09..HEAD -- packages/everything-dev/src/db/run-migrations.ts packages/everything-dev/src/db/layer.ts packages/everything-dev/tests/unit/db-run-migrations.test.ts`
> If any of these changed since this plan was written, compare the "Current
> state" excerpts against the live code before proceeding; on a mismatch,
> treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: MED (migration correctness is load-bearing — the gate must be
  provably equivalent to the current no-op path)
- **Depends on**: 106 recommended first (its reload instrumentation is where
  the adopt-path after-number is read; the boot-side numbers here are
  self-sufficient)
- **Category**: perf
- **Planned at**: commit `0e616a09`, 2026-12-08
- **Feeds**: #1105 phase 3 (lead: "migrate-on-boot on every adopt reload for
  DB-backed slots — gate on schema hash; hypothesis, unmeasured; measure
  first")

## Why this matters

Every plugin initialize — host boot load, dev-serve self-load, and **every
dev adopt reload** of a DB-backed slot — builds the plugin's database layer:
driver open, `runMigrations`, `detectDrift`. Plan 104 recorded the waste
shape: ~24–26 plugin initializations per boot (≈2 per backend — the host and
the dev serve each initialize the same plugin), 2× DB pools per DB-backed
backend, and **210 migration-related log lines in one cold boot**. The
#1105 lead hypothesizes migrate-on-boot is a meaningful share of the adopt
reload's cost and proposes gating it on a schema hash — explicitly marked
**unmeasured**.

The migration runner is already hash-tracked and idempotent: when the
journal holds every local migration, `runLockedTransaction` skips each at
its loop head **before** opening any transaction — so the no-op path today
costs a redundant second journal read (the runner re-reads what `runMigrations`
just read) plus the wrapper machinery, not an advisory lock. That also means
the initialize's real cost is probably elsewhere (the fresh driver open per
layer, on PGlite) — which is exactly why the instrumentation comes first.
The gate is not
"skip migrations" — it is "skip the redundant second read when the journal
read already proves the no-op", plus timing on every stage of the initialize
(driver open, migrate, drift) so boot and adopt reloads carry the number and
the *real* dominant cost is attributable. This plan measures first, gates
second, and records the before/after against plan 104's baseline.

## Current state

- `packages/everything-dev/src/db/layer.ts` — `databaseLayer`, the one call
  every workspace's `DatabaseLive` reaches (`api/src/db/layer.ts:28-34` is
  the api shell's instance; every DB-backed plugin has the same shape).
  Per initialize it: acquires the driver (lines 44-56), loads migrations
  (line 62), runs `runMigrations` (line 69), logs one of
  `[Database] Schema up to date (0 migrations needed, source: …)` /
  `[Database] Applied N/M …` (lines 75-83), then `detectDrift` (line 85).
  **No duration is recorded anywhere** — the measurement gap.
- `packages/everything-dev/src/db/run-migrations.ts:561-654` — the runner:
  ```ts
  export function runMigrations(db, migrations, opts = {}) {
    return Effect.gen(function* () {
      const sorted = [...migrations].sort((a, b) => a.idx - b.idx);
      const journal = opts.journal ?? getMigrationStorage();
      ...
      const knownHashes = new Set<string>();
      for (const migration of sorted) {
        knownHashes.add(migration.hash);
        knownHashes.add(migration.hash.slice(0, 12));
      }

      const adopted = yield* Effect.tryPromise({
        try: () => adoptFromLegacyJournal(db, { journal, knownHashes, duplicateSqlStates }),
        ...
      });
      ...
      const journaledRows = yield* Effect.tryPromise({
        try: () => readJournalRowsIn(db, journalRef(journal)),
        ...
      });
      const unknownRows = journaledRows.filter((row) => !knownHashes.has(row.hash));
      if (unknownRows.length > 0 && process.env.BOS_ALLOW_SCHEMA_AHEAD !== "1") {
        ... // ahead-of-build guard: fail closed (issue #805)
      }

      const { appliedTags, logs } = yield* Effect.retry(
        Effect.tryPromise({
          try: () => runLockedTransaction(db, { sorted, journal, ref: journalRef(journal), schemaName, duplicateSqlStates }),
          ...
        }),
        { schedule: Schedule.spaced("500 millis"), times: 3, while: isRetryableMigrationExecutionError },
      );
      ...
      return { applied: appliedTags.length, total: sorted.length, storage: journal, schema: schemaName };
    });
  }
  ```
  The journal rows carry the migration `hash` as written by
  `runLockedTransaction`; `knownHashes` intentionally matches both the full
  hash and its 12-char slice. The doc comment (lines 540-559) states the
  concurrency model: the run serializes on a journal-scoped advisory
  transaction lock held per migration, so the dev double-boot (plugin
  dev-server + the host's in-process load), parallel test files, and
  overlapping production replicas converge instead of colliding.
- The no-op path today (verified against `run-migrations.ts:431-536`):
  `runLockedTransaction` first reads `journaledHashes` **without any lock**
  (lines 442-447), then the loop head skips every already-journaled
  migration (lines 449-452) before the per-migration transaction that takes
  `pg_advisory_xact_lock` (lines 454-457). With a complete journal, no
  advisory lock is taken, no preflight runs, nothing is written — the cost
  is one `readAppliedHashesIn` SELECT that duplicates the read
  `runMigrations` already made (`readJournalRowsIn`, for the ahead guard).
  The journal INSERT writes the **full** hash (lines 507, 529). The gate's
  equivalence claim: if `journaledRows` contains every `sorted` hash (and
  the ahead-guard passed, so the journal holds nothing unknown), the locked
  run applies nothing and records nothing — skipping it returns an identical
  report and saves the duplicate read. Drift detection (`detectDrift`,
  called by `databaseLayer` after the run) still guards the missing-tables
  case and **must not be skipped**.
- The test pattern — `packages/everything-dev/tests/unit/db-run-migrations.test.ts`:
  real in-memory PGlite + drizzle (`makeDb()`, lines 39-42), migrations
  minted by `migration(idx, tag, statements)` (lines 29-37), the runner
  invoked directly through `runMigrations(db, migrations, { journal,
  schemaName })` (lines 22-29). Journal tables are seeded with raw SQL
  (`seedLegacyJournal`, lines 64-74). New tests model after this file.
- Measured context (plan 104, 2026-12-08): plugin initializations per boot
  ~24–26 (≈12–13 backends × 2); DB pools 2× per DB-backed backend (unchanged
  from #1105's recorded before); 210 migration-related log lines in one
  cold boot; static-slot mode (#1212) already zeroes the serve-side half of
  the double-init when enabled. The per-initialize migrate cost is the
  unknown this plan measures.
- Conventions: Effect v4 tags/errors (`DatabaseError` is thrown with
  `return yield*`); no comments in implementation (decision-comments carry a
  `KEEP` prefix); log lines match the existing `[Database] …` format.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Framework packages' tests | `pnpm run test:framework` | everything-dev, every-plugin, better-near-auth suites all pass |
| Build the changed package | `pnpm run build api` (then any plugin) | the train's staleness check rebuilds `everything-dev` dists first; exit 0 |
| Typecheck | `pnpm run typecheck` | exit 0 (regenerates types first) |
| Lint | `pnpm run lint` | exit 0 (Biome + Effect rules + comment budget) |
| Dev regression (adopt path) | `pnpm run test:regression:http:dev` | all pass |
| Churn arbiter | `pnpm run test:regression:http:churn:dev` | both legs pass (DB-backed adopt reloads stay healthy) |

## Scope

**In scope** (the only files you should modify):
- `packages/everything-dev/src/db/run-migrations.ts` (the gate + nothing else)
- `packages/everything-dev/src/db/layer.ts` (the timing on the existing log lines)
- `packages/everything-dev/tests/unit/db-run-migrations.test.ts` (new tests)
- `docs/plans/107-migrate-on-boot-hash-gate.md` (this file — Measured section)
- `docs/plans/README.md` (this plan's row)
- One changeset for `everything-dev` (`pnpm run changeset`) — it is a
  publishable framework package.

**Out of scope** (do NOT touch):
- `runLockedTransaction`, `adoptFromLegacyJournal`, `readJournalRowsIn`, and
  every other helper's internals — the gate only decides whether to call the
  locked transaction.
- The ahead-of-build guard's semantics (`BOS_ALLOW_SCHEMA_AHEAD`) and its
  position in the flow.
- `detectDrift` and its call site in `databaseLayer` — the drift safety net
  stays on every initialize.
- The seed runner (`packages/everything-dev/src/services/seed/runner.ts`) —
  it composes the same layer and inherits the change.
- Any plugin workspace or the api/auth shells.

## Git workflow

- Branch: `perf/107-migrate-journal-gate`
- Commit style: conventional commits — e.g.
  `perf(everything-dev): skip the migration run when the journal is complete (#1105)`
- Add the changeset in the same commit as the code change; describe the
  behavior (timing line + the no-op gate), not the implementation.

## Steps

### Step 1: Measure first — put the duration on the existing log lines

In `packages/everything-dev/src/db/layer.ts`, capture three wall-clock
durations and append them to the log lines that already print — **no new
lines** (the 210-line problem is log volume):

- Wrap the `runMigrations` call; append `in ${Date.now() - migrateStartedAt}ms`
  to **both** migrate lines ("Schema up to date" and "Applied N/M") — this
  measures migrate only.
- Wrap the `detectDrift` call and the driver acquire; extend the existing
  `[Database] Ready` line (it prints on the healthy path, after
  `detectDrift`) to carry the other two shares:
  `[Database] Ready (driver open ${…}ms, drift ${…}ms)`.

The unhealthy drift paths (drift-safe-repair / drift-manual) keep their
existing warning lines untouched — unhealthy boots are not the perf
question.

**Verify**: `pnpm run test:framework` → all pass (unit suites assert on log
content nowhere for these lines — if a snapshot test now trips, update the
snapshot and say so in the commit). Then boot a dev session
(`BOS_VERBOSE=1 pnpm run dev`), grep the logs for `[Database]` lines, and
fill the Measured section's boot table: per DB-backed slot — driver-open ms,
migrate ms, drift ms. Two boots (one cold-ish, one warm).

### Step 2: Read the numbers and decide what the gate is worth

The gate's saving is exactly the runner's duplicate journal SELECT per
initialize — small by construction. The measurement decides where the real
cost sits. Pre-registered rule:

- If **migrate + drift** median per DB-backed slot is ≥ 100ms warm, or the
  reload attribution (plan 106) shows migrate ≥ 25% of reload — the gate is
  the perf fix it was hypothesized to be; land it and record the ratio.
- If **driver open** dominates the initialize (likely on PGlite: WASM
  instantiation + data-dir open per fresh layer) — the gate still lands as
  hygiene (strictly less work), but the *reload* lever is driver/pool reuse
  across adopt reloads, which is a different plan: file it as a follow-up
  issue with the driver-open numbers before writing any gate code.

Record which branch fired in the Measured section.

### Step 3: Gate the locked transaction on journal completeness

In `packages/everything-dev/src/db/run-migrations.ts`, after the
`unknownRows` guard and before the `Effect.retry(runLockedTransaction)`
block:

```ts
const appliedHashSet = new Set(journaledRows.map((row) => row.hash));
const journalComplete = sorted.every(
  (migration) =>
    appliedHashSet.has(migration.hash) ||
    appliedHashSet.has(migration.hash.slice(0, 12)),
);
if (journalComplete) {
  return {
    applied: 0,
    total: sorted.length,
    storage: journal,
    schema: schemaName,
  };
}
```

Equivalence argument (put it in the changeset, not as a code comment): the
ahead-guard already failed the boot if the journal holds rows this build
doesn't know, so `journalComplete` ⇒ the journal holds exactly the local
set ⇒ the locked run's loop head would skip every migration, open no
transaction, take no advisory lock, apply nothing, and record nothing —
the return value (`applied: 0`) is identical, and the gate saves the
runner's duplicate `readAppliedHashesIn` SELECT (the runner re-reads the
journal `runMigrations` already read for the ahead guard). The first boot
(no journal table), partial journals, and drift cases all fail
`journalComplete` and take the existing path. `adoptFromLegacyJournal`
still runs before the gate, so a legacy journal is copied in first and the
gate sees the copied rows.

**Verify**: `pnpm run test:framework` → all pass (existing characterization
tests must be untouched and green).

### Step 4: Characterize the gate with tests

Model after `db-run-migrations.test.ts` (real PGlite, raw-SQL journal
seeding). Add to that file:

1. **journal complete → no locked run**: seed the workspace journal with all
   migration hashes, run the runner, assert `applied === 0` — and assert the
   skip by observing that a migration whose SQL would fail loudly if
   executed (e.g. an invalid statement in one migration's `sql`) still
   returns applied 0 without error.
2. **partial journal → locked path still runs**: seed only some hashes, run,
   assert the missing migration applies (`applied === 1`) and the journal
   gains the row.
3. **ahead journal still fails**: seed a hash the build doesn't know, assert
   the runner fails with the ahead error (this exists — keep it green under
   the gate by placing the guard before it, which Step 3 does).
4. **empty journal (first boot)**: no journal table, run, assert all
   migrations apply.

**Verify**: `pnpm run test:framework` → all pass including the four new
tests.

### Step 5: Prove the adopt path and record the after-number

1. `pnpm run build api` then `pnpm run dev` boot ×2 — the `[Database]`
   lines now carry the gated timings; fill the Measured section's after
   table.
2. `pnpm run test:regression:http:churn:dev` — the churn legs reload
   DB-backed slots (votes, api) through the adopt; they must pass. If plan
   106 has landed, record the reload ms before/after from its log line;
   otherwise note 106 is pending.
3. `pnpm run test:regression:http:dev` — full dev suite green.

**Verify**: all three commands exit 0; Measured section filled; README row
updated.

## Test plan

- New tests: the four cases in Step 4, in
  `packages/everything-dev/tests/unit/db-run-migrations.test.ts`, modeled on
  the file's existing harness (in-memory PGlite, raw-SQL journal seeds, the
  shared `runMigration` helper).
- Existing coverage that guards this change: the file's characterization
  suite (legacy-journal adoption, retry behavior, drift interactions) and
  `db-lockfile.test.ts` / `db-driver-pglite-guard.test.ts` for the driver
  plane the gate does not touch.
- Verification: `pnpm run test:framework` → all pass; churn + dev regression
  suites green per Step 5.

## Done criteria

- [ ] `[Database]` migrate lines carry `in <n>ms` and the `Ready` line
      carries driver-open + drift ms; boot + reload timings
      recorded in the Measured section
- [ ] The gate returns `applied: 0` without the locked transaction when the
      journal is complete; partial/empty/ahead journals take the existing
      path
- [ ] Four new characterization tests green; existing suite untouched and
      green
- [ ] Churn arbiter + dev regression green (DB-backed adopt reloads healthy)
- [ ] Changeset added for `everything-dev`
- [ ] `pnpm run typecheck`, `pnpm run lint` exit 0; build train run
      (`pnpm run build api`)
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The journal's hash format is not the plain migration `hash` string —
  verify against `runLockedTransaction`'s INSERT (it writes the full hash,
  `run-migrations.ts:507`/`529`) and the loop-head comparison (it matches
  both full and 12-char, lines 449-452); adapt the gate to the real stored
  format before proceeding; if the stored format is mixed (some rows full,
  some sliced), STOP and report.
- Any existing characterization test fails after Step 3 — the equivalence
  argument is wrong somewhere; do not update tests to make them pass.
- The churn legs fail after the gate (an adopt reload of a DB-backed slot
  breaks) — the gate changed behavior on the reload path; report with logs.
- Reading `runLockedTransaction`'s body reveals a side effect on the
  no-op path beyond "skip everything at the loop head" (i.e. something the
  journal-complete case would still need) — STOP if the equivalence claim
  does not hold.

## Maintenance notes

- The gate makes the journal read the single source of truth for "up to
  date": any future change to what `runLockedTransaction` writes into the
  journal (new columns, hash formats) must keep `journalComplete` honest —
  add a characterization test alongside any such change.
- The double-init itself (host + dev-serve initialize per backend) is plan
  062/069's collapse, not this plan's; the static-slot topology (#1212)
  already zeroes the serve-side half when enabled. This plan's numbers
  should be re-recorded if that topology becomes the default (plan 105's
  verdict).
- The timing line format (`in <n>ms` appended to the existing lines) is the
  measurement surface for the next #1105-style re-baseline; keep it stable.
- Reviewer scrutiny: the equivalence argument (changeset) and the gate's
  position **after** the ahead-guard are the two things to review — the
  ahead-guard failing closed is what makes "journal complete" mean "exactly
  the local set".

## Measured

_(executor fills)_

**Boot (before the gate)** — per DB-backed slot, from the instrumented
`[Database]` lines, median across 2 boots:

| slot | driver open ms (cold-ish) | migrate ms (cold-ish) | drift ms (cold-ish) | driver open ms (warm) | migrate ms (warm) | drift ms (warm) |
|---|---|---|---|---|---|---|
| api | | | | | | |
| auth | | | | | | |
| <plugin> | | | | | | |

**Adopt reload** — reload ms attributable to the db layer (driver + migrate
+ drift; plan 106's reload line, or "106 pending"): ______

**Step 2 branch fired**: ______ (and the gate's recorded rationale)

**After the gate**: same table, same boots, plus churn verdict. Difference:
______
