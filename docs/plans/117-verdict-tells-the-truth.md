# Plan 117: The verdict tells the truth — integrity failures are representable, the verdict reads the host's own health, and the watchdog alerts on replacement-due

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md` — unless a reviewer dispatched you and told you
> they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat d3932d21..HEAD -- host/src/services/snapshot-watch.ts packages/everything-dev/src/services/convergence/verdict.ts packages/everything-dev/src/handlers/info.ts packages/everything-dev/src/services/deploy/promote-probe.ts host/src/program.ts host/tests/unit/snapshot-watch.test.ts packages/everything-dev/tests/unit/convergence-verdict.test.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (the verdict union and the info result gain statuses —
  consumers that exhaustively switch need updating; schema tests may pin the
  wire)
- **Depends on**: none (conceptually rides ADR 0074 / plan 111, which are
  landed enough for all three fixes)
- **Category**: bug
- **Planned at**: commit `d3932d21`, 2026-12-15
- **Origin**: the 2026-12-15 journey audit (findings S4, F1, F4). ADR 0074's
  rule: the verdict is computed once, and the watchdog exists for "an outside
  view that differs from the inside view". Today three holes let it lie.

## Why this matters

1. **Integrity failure on an unchanged pointer is unrepresentable.** When the
   pointer is unchanged but entry verification fails, the watch logs
   `INTEGRITY FAILURE` and returns `outcome: "clean"` — so
   `/.well-known/version`, the signal built so drift gets noticed (the
   November incident's lesson), reports a clean verdict while pinned bytes on
   the serving side are wrong.
2. **The verdict never reads `/health`.** The two health surfaces are disjoint
   unions: `/health` carries api/auth/SSR/plugin status, the version endpoint
   carries the verdict — and `bos info` fetches only the version endpoint. A
   host whose own `/health` says `degraded` can print `lockstep`.
3. **The watchdog never alerts on replacement-due.** `infoExitsNonzero`'s
   fatal set omits `restart-pending`, so a fleet sitting in the stale-serving
   state produces green watchdog runs — but plan 111 L3.1 explicitly decides
   exit 1 names `replacement-due`. The code lags the plan; this plan settles
   it toward the plan.

## Current state

- `host/src/services/snapshot-watch.ts:75`:

  ```ts
  export type WatchTickOutcome = "clean" | "swapped" | "held" | "swap-failed" | "pointer-unreachable";
  ```

- The unchanged-pointer integrity branch (`snapshot-watch.ts:250-263`):

  ```ts
  yield* Effect.tryPromise(() => deps.verifyEntries(config)).pipe(
    Effect.catch((cause) => {
      logger.error(
        `[IntegrityMonitor] INTEGRITY FAILURE for ${config.account}/${config.domain ?? ""}:`,
        cause instanceof Error ? cause.message : cause,
      );
      return Effect.void;
    }),
  );
  return { lastSeen: deps.lastSeen, outcome: "clean" };
  ```

- `recordTickOutcome` (`snapshot-watch.ts:105-132`) counts only
  `swap-failed`/`pointer-unreachable` as failures; everything else resets the
  streak.
- `packages/everything-dev/src/services/convergence/verdict.ts:60-67` — the
  watch arm keys on one outcome:

  ```ts
  if (inputs.watchLastOutcome === "swap-failed") {
    return { status: "watch-unhealthy", outcome: inputs.watchLastOutcome, ... };
  }
  ```

- `packages/everything-dev/src/services/deploy/promote-probe.ts:26-30`:

  ```ts
  export const UNHEALTHY_WATCH_OUTCOMES: readonly string[] = [
    "swap-failed",
    "held",
    "pointer-unreachable",
  ];
  ```

  (`"held"` in that set is a separate known bug — out of scope here, do not
  change it.)
- `host/src/program.ts:242-290` — `/health` computes `api`, `auth`, `ssr`
  (`compositionHealth`), plugin `failures`/`warnings`, `snapshot` boot health
  from in-scope variables. `program.ts:292-329` — the version endpoint
  computes `convergenceVerdict` from pointer/watch/restart/clientEvents only;
  none of `/health`'s inputs flow in.
- `packages/everything-dev/src/handlers/info.ts:109-117`:

  ```ts
  const fatalStatuses: readonly InfoResult["status"][] = [
    "adopt-failing",
    "digest-mismatch",
    "pointer-unreadable",
    "client-events-degraded",
  ];

  export const infoExitsNonzero = (status: InfoResult["status"]): boolean =>
    fatalStatuses.includes(status);
  ```

  and `infoStatusOf` maps `verdict.status` `"replacement-due"` →
  `"restart-pending"` (not fatal). Plan 111 L3.1
  (`docs/plans/111-one-verdict-one-wire.md:27`): "exit 0 healthy, exit 1
  naming the arm (`digest-mismatch`, `watch-unhealthy`, `replacement-due`,
  `pointer-unreadable`, `client-events-degraded`)".
- `host/tests/unit/snapshot-watch.test.ts:129` already has "alerts on
  entry-verification failure when the pointer is unchanged" — it asserts the
  log fires; the outcome stays `"clean"` today.
- `.github/workflows/convergence.yml:30-39` keys entirely on `bos info`'s
  exit code — no workflow change needed once the exit code is honest.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Host unit tests | `pnpm --filter host test` | all pass |
| Framework unit tests | `pnpm --filter everything-dev test:unit` | all pass |
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `host/src/services/snapshot-watch.ts`
- `packages/everything-dev/src/services/convergence/verdict.ts`
- `packages/everything-dev/src/handlers/info.ts` (fatal set + status mapping +
  wire parsers if the health summary needs one)
- `packages/everything-dev/src/services/deploy/promote-probe.ts`
- `packages/everything-dev/src/contract.ts` (InfoResult schema Literals only,
  if the new status requires it)
- `host/src/program.ts` (version endpoint: fold the health summary in)
- `host/tests/unit/snapshot-watch.test.ts`
- `packages/everything-dev/tests/unit/convergence-verdict.test.ts`
- `packages/everything-dev/tests/unit/` (new info-exit-code test if needed)

**Out of scope** (do NOT touch):
- `promote-probe.ts`'s `"held"` entry — the "held is unhealthy" mis-
  classification is a separate finding (R4), planned separately; do not fix
  or refactor it here.
- `packages/everything-dev/src/ui/inspect.tsx` — the console's local
  predicate (DX-03) is deferred; it will keep working off the unchanged
  fields.
- The convergence workflow — exit codes drive it already.

## Git workflow

- Branch: `plan/117-verdict-tells-the-truth`
- Commit per step; conventional commits, e.g.
  `fix(host): an unchanged-pointer integrity failure is a watch outcome, not "clean"`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: `integrity-failed` becomes a watch outcome

Extend `WatchTickOutcome` with `"integrity-failed"`. In the unchanged-pointer
branch, capture the verification cause into a `TickFailure`
(`{ message: describeCauseChain-ish }` — match how swap-failure builds its
`failure`) and return `{ lastSeen, outcome: "integrity-failed", failure }`
instead of `"clean"`. Extend `recordTickOutcome` to treat
`"integrity-failed"` like `swap-failed`/`pointer-unreachable` (streak +1,
retargetable by digest — use the failure's message as the streak key where
`digest` is absent). Check `stalledAdoptionReplacementDue`'s inputs: only
adopt-stall counts toward replacement — leave that semantics alone; integrity
streaks must NOT trigger self-replacement (they mean wrong bytes, not a bad
pointer).

**Verify**: `pnpm --filter host test` → the existing tick tests pass; update
`snapshot-watch.test.ts:129` to assert `outcome === "integrity-failed"` and
the ledger streak is 1.

### Step 2: The verdict's watch arm covers the unhealthy set

In `verdict.ts`, change the watch arm's condition from
`inputs.watchLastOutcome === "swap-failed"` to a local set
`["swap-failed", "pointer-unreachable", "integrity-failed"]` (read the full
function first — if `pointer-unreachable` is already handled, extend rather
than duplicate). Keep the returned `outcome` field carrying the actual
outcome. Extend `convergence-verdict.test.ts`: a payload with
`watchLastOutcome: "integrity-failed"` yields `"watch-unhealthy"`.
Deliberately do NOT share the constant with `promote-probe`'s
`UNHEALTHY_WATCH_OUTCOMES` (that set has the unrelated `"held"` bug).

**Verify**: `pnpm --filter everything-dev test:unit -- convergence-verdict` →
passes.

### Step 3: The promote probe treats integrity failure as unhealthy

Add `"integrity-failed"` to `UNHEALTHY_WATCH_OUTCOMES` in
`promote-probe.ts`. Grep its consumers (`isUnhealthyWatchOutcome`) to confirm
no exhaustive switch breaks.

**Verify**: `pnpm --filter everything-dev test:unit` → all pass.

### Step 4: The version endpoint folds in the host's health summary

In `program.ts`'s version endpoint, compute a compact summary from the same
in-scope sources `/health` uses (lines 242-290): `apiReady`, `authReady`
(`plugins.auth`), `ssrStatus` (`compositionHealth.status`), and plugin
failure/warning counts. Add it to the payload as
`health: { api: "ready"|"unavailable", auth: ..., ssr: <status>, pluginFailures: n, pluginWarnings: n }`.
Extend `convergenceVerdict`'s inputs with `hostHealthDegraded?: boolean`
(derived: `!apiReady || !authReady || ssrStatus !== "ready" ||
pluginFailures > 0`) and a new arm placed **after** the watch arm and
**before** digest-mismatch: returns
`{ status: "host-degraded", health: <summary> }`.

> **Maintenance note (landed amendment, 2026-12-16):** the derived formula as
> written above diverges from `/health` itself, which treats `ssr: "disabled"`
> (`composeOk = !ssrEnabled || ready`) and an absent auth plugin (reported but
> not gated) as *healthy* — so the formula as written marks every CSR-only
> host (unpinned remote UIs, a real production shape) and every auth-less
> composition permanently `host-degraded`, `bos info` exit 1, against its own
> ready `/health`. Landed as written-but-exempted: the health arm degrades on
> `api !== "ready"`, ssr not-ready-and-not-disabled, or `pluginFailures > 0`;
> auth follows `/health` and does not gate. The core-only golden pin asserts
> healthy.

**Verify**: `pnpm run typecheck` → exit 0 (consumers of `ConvergenceVerdict`
that exhaustively switch will error — update them: `infoStatusOf`, any test
fixtures). `pnpm --filter everything-dev test:unit -- convergence-verdict` →
extend with a host-degraded case.

### Step 5: `bos info` names the new arms — and exits nonzero on them

In `handlers/info.ts`: map verdict `"host-degraded"` → new `InfoResult`
status `"host-degraded"` (extend the schema Literals in `contract.ts` where
`InfoResult`'s status union lives); map `"restart-pending"` — and add both
`"restart-pending"` and `"host-degraded"` to `fatalStatuses`. This satisfies
plan 111 L3.1's exit-code contract (`replacement-due` exits 1). Extend the
step-6 test from plan 114 (`info-wire.test.ts`) or create it here if 114
hasn't landed: a `host-degraded` payload and a `replacement-due` verdict each
exit nonzero.

**Verify**: `pnpm --filter everything-dev test:unit` → all pass. `pnpm run typecheck && pnpm run lint` → exit 0.

### Step 6: Wire-level consistency

`handlers/info.ts`'s parsers (`watchWireOf`, `clientEventsOf`) read the
version payload — add a `healthWireOf`-style reader for the new `health`
field and thread it into `convergenceVerdictFromVersion`'s inputs (the
`host-degraded` arm must work for remote hosts via `bos info`, not only
locally). If `packages/everything-dev` has a version-payload type shared with
the host, extend it there; do not duplicate a second shape.

**Verify**: `pnpm --filter everything-dev test:unit -- info-wire` (or the
plan-114 equivalent) → passes with a `health`-carrying payload.

## Test plan

- `snapshot-watch.test.ts`: integrity failure → outcome `"integrity-failed"`,
  streak recorded, no self-replacement verdict change.
- `convergence-verdict.test.ts`: `integrity-failed` → `"watch-unhealthy"`;
  `hostHealthDegraded` → `"host-degraded"`; degraded + healthy pointer still
  `"host-degraded"` (arm precedence per step 4).
- `info-wire.test.ts` (new or from plan 114): swap-failed, integrity-failed,
  host-degraded, restart-pending payloads each exit nonzero; quiet payload
  exits 0.
- Verification: `pnpm --filter host test && pnpm --filter everything-dev test:unit`
  all pass.

## Done criteria

- [ ] An unchanged-pointer integrity failure surfaces as
      `watch.lastOutcome: "integrity-failed"` and flips the verdict to
      `"watch-unhealthy"` (unit-pinned)
- [ ] `/.well-known/version` carries the `health` summary;
      `bos info` prints `host-degraded` on a degraded host and exits 1
- [ ] `restart-pending` exits 1 (plan 111 L3.1 satisfied)
- [ ] `pnpm --filter host test`, `pnpm --filter everything-dev test:unit`,
      `pnpm run typecheck`, `pnpm run lint` all exit 0
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- Exhaustive switches on `WatchTickOutcome` or the verdict/status unions
  break in files outside the in-scope list (e.g. the ui console, the deploy
  gate) — stop and list them; widening unions may need the maintainer's OK
  on those consumers.
- A schema/golden test pins the version payload's exact key set and refuses
  the additive `health` field — stop and report the file; additive wire
  fields should win, but the pin may be load-bearing (ADR 0074's allowlist
  tests are the precedent).
- Arming the watchdog against a real degraded host is required to verify and
  no hermetic way exists — stop; unit tier is the bar for this plan.

## Maintenance notes

- The verdict's arm order (watch → host-degraded → digest → client-events)
  is a decision this plan makes silently — if the maintainer prefers
  host-degraded to dominate, it's a one-line reorder; record the choice in
  the PR description.
- `"held"` still sits in `UNHEALTHY_WATCH_OUTCOMES` (separate bug R4) — when
  that fix lands, this plan's local unhealthy set is the candidate to
  consolidate with it.
- Plan 111's remaining TODO arms (incident-mode caps, the write half) are
  untouched here; this plan only makes the existing arms honest.
