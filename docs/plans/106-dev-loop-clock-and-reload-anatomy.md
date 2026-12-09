# Plan 106: De-quantize the churn clock and attribute the post-#1170 adopt handoff

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat 0e616a09..HEAD -- tests/regression/http/plugin_churn_test.go tests/regression/http/internal/regtest/churn.go host/src/services/dev-plugin-adopt.ts packages/everything-dev/src/services/dev/adopt.ts`
> If any of these changed since this plan was written, compare the "Current
> state" excerpts against the live code before proceeding; on a mismatch,
> treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW (test harness + one log line; no serving-path behavior change)
- **Depends on**: none (107 consumes this plan's reload attribution)
- **Category**: perf
- **Planned at**: commit `0e616a09`, 2026-12-08
- **Feeds**: #1105 phase 3 (lead: "dev-loop adopt handoff — ~2s of the 3.4s loop")

## Why this matters

The dev loop (edit → serving) is #1105's plane 1 — the felt latency of every
plugin/api edit. Plan 104 measured **3.4s** per leg (plugin 3443ms, api
3472ms) with only ~1.4s attributable to the rebuild. The remaining ~2s is
labeled "adopt handoff", but two things hide inside it:

1. **Measurement quantization** — the churn harness polls serving every
   `2 * time.Second`, so the first observation of the moved generation adds
   an arbitrary 0–2s that belongs to the clock, not the loop. Plan 104's own
   note says it: "the poll cadence quantizes the measurement, not the loop".
2. **The reload itself** — the host's adopt reload (`pluginRuntime.reloadPlugin`:
   MF remote re-fetch + re-eval + the plugin's initialize layer, which for
   DB-backed slots opens a fresh DB driver and runs migrate-on-boot + drift
   detection) has **no timing instrumentation**, so its share of the ~2s is
   unknown.

Two sibling fixes already landed and must NOT be re-planned: #1077 (watch
builds run `--mode development`, PR #1091, 2026-11-30) and #1103's
settle-tax cut (PR #1170, 2026-12-01 — the adopt arms from the builder's
`dev-generation.json` done-signal; the 3s content-stability window is now the
fallback for slots without a marker). This plan makes the loop's clock
honest and attributes the remainder, so the next optimization rides numbers
instead of the stale #1105 table.

## Current state

- `tests/regression/http/plugin_churn_test.go` — the churn money test
  (#942/#1105). The edit→serving clock starts at the churn trigger, then
  polls every 2s:
  ```go
  // plugin_churn_test.go:47-63
  churnStartedAt := time.Now()
  marker := regtest.EditVotesSourceWithMarker(t)
  regtest.DevShapeRebuildPlugin(t, "plugins/votes")

  deadline := time.Now().Add(90 * time.Second)
  swapped := false
  for time.Now().Before(deadline) {
      if pluginVoteCount(t, client, entityID, "post-churn", marker) == marker {
          swapped = true
          recordChurnElapsed(t, "plugin", time.Since(churnStartedAt))
          break
      }
      time.Sleep(2 * time.Second)   // ← the quantization
  }
  ```
  `TestApiChurnAdopt` has the identical shape at lines 168-185. The clock
  aggregates in `recordChurnElapsed` (lines 264-292: per-leg samples + an
  n/min/p50/p90/max distribution line, `[churn-elapsed]` prefix).
- `tests/regression/http/internal/regtest/churn.go:243-265` —
  `DevShapeRebuildPlugin` runs the workspace's `pnpm run build` with
  `BOS_DEV_SERVER=1` and logs `dev-shape <dir> rebuild took <ms>`. Two
  fidelity facts the plan must carry into the recorded anatomy:
  - It is a **one-shot** build, not the watcher's incremental rebuild — the
    harness rebuild is an upper bound on the real watch rebuild.
  - `every-plugin build` ignores extra argv (`packages/every-plugin/src/cli.ts`,
    `case "build": return runRspack()`), so the harness rebuild runs
    **production-mode** (no `--mode development`); the real watcher passes
    `--mode development` (PR #1091). Rebuild-leg numbers are therefore
    conservative for both cost and shape — record, don't "fix", unless told.
- `host/src/services/dev-plugin-adopt.ts` — the dev host's adopt loop
  (ADR 0051). Post-#1170 shape: event-driven ticks (fs.watch burst → one
  tick after a 75ms coalesce window, `DEV_ADOPT_EVENT_COALESCE_MS` line 266),
  the done-signal gates moves (`buildReady` from `readDevBuildSignal` →
  `dist/dev-generation.json`), a pre-commit re-verify (#1103, lines 127-144),
  and a slow fallback poll (`DEV_ADOPT_MIN_FALLBACK_POLL_MS = 2_000`, line
  269) that is only the recurring cadence when no events fire. The reload:
  ```ts
  // dev-plugin-adopt.ts:395-438 (excerpt)
  const reload = async (key: string): Promise<void> => {
    const record: HostPluginEntry | undefined = input.plugins.plugins[key];
    const loadArgs = record?.loadArgs;
    if (!record || !loadArgs) {
      throw new Error(`no captured load args for ${key} — cannot reload`);
    }
    ...
    const fresh = (await pluginRuntime.reloadPlugin(
      loadArgs.runtimeId,
      loadArgs.config as never,
      Object.keys(freshSiblings).length > 0 ? freshSiblings : undefined,
    )) as unknown as { ... };
    ...
    input.serving.swap(key, updated.router, fresh.initialized?.effectContext);
  };
  ```
  No duration is recorded anywhere on this path — the gap this plan fills.
- `packages/every-plugin/src/dev/generation.ts` (exported as
  `every-plugin/dev-generation` by PR #1170's changeset) — the marker
  contract: `status: "ready" | "building"` written by the watch builders.
- `tests/regression/http/internal/regtest/churn.go:390-403` — `LinesSince`
  scans log bytes appended after a snapshot; the churn tests already use it
  to wait for supervisor lines like `[dev] plugins/votes moved to generation
  1`. Host-child log lines (the host is a session unit; its stdout pumps
  into the session log) reach the same files the harness reads via
  `RegressionLogsWithMarks`.
- Measured context (plan 104 §6, 2026-12-08, `BOS_FIXTURE_CHURN=1` dev:ssr):
  plugin leg rebuild 1433ms / edit→serving 3443ms; api leg rebuild 1467ms /
  edit→serving 3472ms; n=2, min 3443, p50 3458, p90 3469, max 3472.
  Plan-062's per-service ready proxy put the reload at ~1.0–2.3s.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Churn suite (both legs) | `pnpm run test:regression:http:churn:dev` | both legs pass, `[churn-elapsed]` lines printed |
| Host unit tests | `pnpm --filter host test` | all pass (NODE_ENV=production pin is in the workspace script — never run bare vitest) |
| Lint | `pnpm run lint` | exit 0 |
| Typecheck | `pnpm run typecheck` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `tests/regression/http/plugin_churn_test.go`
- `tests/regression/http/internal/regtest/churn.go` (only if a helper is
  needed for the phase-mark recording)
- `host/src/services/dev-plugin-adopt.ts` (the reload timing log)
- `host/tests/unit/dev-plugin-adopt.test.ts` (only if the change moves
  injectable seams — see Step 2)
- `docs/plans/106-dev-loop-clock-and-reload-anatomy.md` (this file — Measured
  section)
- `docs/plans/README.md` (this plan's row)

**Out of scope** (do NOT touch):
- `packages/everything-dev/src/services/dev/adopt.ts` — the shared adopt
  state machine (settle semantics, fingerprint verification). The settle
  machine's correctness is load-bearing (ADR 0051 as amended by #1170); its
  no-half-generation guarantee must survive untouched.
- `packages/every-plugin/src/**` — the marker contract, watcher flags, and
  build configs are landed (#1091/#1109/#1170); no build-plane changes here.
- The churn tests' coherence invariant (`pluginVoteCount` /
  `apiPingStatus`), the 90s deadline, and the fixture-edit helpers — the
  poll cadence and the recorded metrics are the only harness changes.
- Any `logger.warn`→`logger.info` level reshuffles beyond the one new line.

## Git workflow

- Branch: `perf/106-dev-loop-clock`
- Commit style: conventional commits — e.g.
  `perf(dev): the churn clock reads at 200ms and the adopt reload records its duration (#1105)`
- The changeset rule: `host` is a private workspace — no changeset needed for
  the host log line. If (and only if) a publishable package file changes,
  add one via `pnpm run changeset`.

## Steps

### Step 1: De-quantize the churn clock (2s → 200ms)

In `tests/regression/http/plugin_churn_test.go`, change both poll-loop sleeps
(`time.Sleep(2 * time.Second)` in `TestPluginChurnAdopt` and
`TestApiChurnAdopt`) to `time.Sleep(200 * time.Millisecond)`. Keep the 90s
deadline and everything else identical. The GET/POST probes are cheap
(regtest helpers fail loud on non-200) — a 200ms cadence matches the
supervisor's own readiness poll granularity
(`packages/everything-dev/src/services/boot/readiness.ts:21`).

**Verify**: `pnpm run test:regression:http:churn:dev` → both legs pass and
print `[churn-elapsed]` lines. Expect the printed edit→serving values to drop
(vs. plan 104's 3443/3472ms) by up to ~2s — that drop is quantization leaving
the measurement, not an optimization. Say so in the commit message.

### Step 2: Record the reload duration

In `host/src/services/dev-plugin-adopt.ts`, wrap the reload body (the
`pluginRuntime.reloadPlugin` call through the `input.serving.swap`) with a
wall-clock duration and log it once per committed reload:

```ts
const reloadStartedAt = Date.now();
// ... existing reloadPlugin + serving.swap ...
logger.info(
  `[DevPluginAdopt] ${label} reload took ${Date.now() - reloadStartedAt}ms`,
);
```

Place the log after the swap succeeds (a failed reload keeps the old
generation and already logs a failure line — do not double-log). Match the
neighboring style: `logger.info` with the `[DevPluginAdopt]` prefix and the
`label` from the enclosing scope (`labelOf(key)` is in scope inside
`forkDevPluginAdopt`; if the closure doesn't carry `label`, compute it the
way the move log does).

**Verify**: `pnpm --filter host test` → all pass. `pnpm run lint` → exit 0.

### Step 3: Add the rebuild→serving phase mark to the harness

In both churn tests, capture the moment the dev-shape rebuild returns and
report the two phases separately — the edit→serving aggregate stays, a new
`[churn-elapsed]` line adds the decomposition:

```go
churnStartedAt := time.Now()
marker := regtest.EditVotesSourceWithMarker(t)
regtest.DevShapeRebuildPlugin(t, "plugins/votes")
rebuildDoneAt := time.Now()
// ... poll loop; on success:
recordChurnElapsed(t, "plugin", time.Since(churnStartedAt))
t.Logf("[churn-elapsed] %s leg: rebuild→serving %dms (rebuild %dms)",
    "plugin", time.Since(rebuildDoneAt).Milliseconds(),
    rebuildDoneAt.Sub(churnStartedAt).Milliseconds())
```

(Apply the same to the api leg. If you prefer a helper in `churn.go` to keep
the two tests symmetric, add one — `regtest` helpers like `DevShapeRebuildPlugin`
are the pattern.)

### Step 4: Re-record the anatomy and attribute the handoff

1. `pnpm run test:regression:http:churn:dev` (n=2 legs minimum; run the
   suite twice if you want n=4 samples).
2. From the session log the harness reads (`.bos/logs/regression-*.log` —
   the paths `RegressionLogsWithMarks` returns), confirm the new
   `[DevPluginAdopt] plugins/votes reload took <ms>ms` and
   `[DevPluginAdopt] api reload took <ms>ms` lines appear — non-api/auth
   labels are repo-relative workspace paths (`labelOf` → `workspaceLabel`),
   the same shape as the supervisor's `[dev] plugins/votes moved to
   generation 1` needle. Record the reload ms per leg into the Measured
   table.
3. Fill the Measured section: per leg — edit→rebuild-done (rebuild),
   rebuild→serving (handoff), reload ms, edit→serving total; compare against
   plan 104's recorded table.

**Verify**: the Measured table has all four numbers for each leg; the reload
lines appeared in the logs (if a reload line never appears after two full
suite runs, that is a STOP condition — the log plumbing assumption is false).

### Step 5: Attribute and file the next lever

Pre-registered interpretation (write it into the Measured section):

- **handoff − reload ≤ 300ms** → the adopt handoff is event-driven and
  effectively free; the loop's remainder is the reload. The reload's
  initialize share is plan 107's measurement target; if reload > 800ms,
  file a follow-up issue for the MF re-eval share with the recorded numbers.
- **handoff − reload > 1s** → an unaccounted mechanism sits between
  build-done and the reload. STOP and report with the logs — do not guess.
- Update the plan's row in `docs/plans/README.md`.

## Test plan

- The churn suite is the test: both legs must pass with the 200ms cadence —
  the poll loop's coherence invariant (every response is the old or the new
  generation, never an error) rides every poll, and a faster cadence
  exercises it 10× more per leg.
- Host unit tests must stay green (the reload change touches the armed loop's
  closure; `host/tests/unit/dev-plugin-adopt.test.ts` covers the tick
  machinery through injected deps — if your edit changed a dep signature,
  extend that file; if not, no new test is needed for a log line).
- Verification: `pnpm run test:regression:http:churn:dev` → both legs pass;
  `pnpm --filter host test` → all pass; `pnpm run lint` → exit 0.

## Done criteria

- [ ] Both churn poll loops sleep 200ms; the 90s deadline and coherence
      invariant are unchanged
- [ ] `[DevPluginAdopt] <label> reload took <ms>ms` logs on every committed
      reload; host tests and lint green
- [ ] Both legs print the rebuild→serving decomposition line
- [ ] Measured section filled with per-leg rebuild / handoff / reload /
      total and the pre-registered attribution
- [ ] `git status --porcelain` shows only in-scope files
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The excerpts in "Current state" don't match the live code (the adopt loop
  moved again — e.g. another adopt PR landed; re-verify against the new
  shape before proceeding).
- The `[DevPluginAdopt] reload` lines never appear in the regression logs
  after two full suite runs (the host-child log plumbing assumption is
  false — report which log files you checked).
- `handoff − reload > 1s` (Step 5's unknown-mechanism branch) — record the
  logs and stop.
- The churn legs fail for reasons unrelated to the cadence change (coherence
  failures, adopt never commits) — a red churn arbiter is a correctness
  gate, not a perf gate.

## Maintenance notes

- The 200ms cadence makes the churn suite marginally chattier (10× polls per
  leg); if the suite's runtime grows materially, the poll is the knob —
  never reintroduce quantization silently, record the trade instead.
- Plan 107's gate work reads the reload ms from this plan's Measured table
  and from the new log line; keep the line's format stable (`reload took
  <n>ms`) — a future consumer may parse it the way the harness parses
  supervisor needles today.
- The harness's one-shot production-mode rebuild fidelity gap is recorded,
  not fixed: `every-plugin build` drops argv, and closing that gap is a CLI
  change (`every-plugin build --mode development` passthrough) that belongs
  to the build plane, not the loop's clock.
- If the settle machine ever changes again (another ADR 0051 amendment),
  re-run this plan's Step 4 once — the anatomy is machine-relative and
  lands stale.

## Measured

_(executor fills — per leg: rebuild, handoff, reload, total; then the
attribution paragraph per Step 5)_

| leg | rebuild (edit→build-done) | handoff (build-done→serving) | reload | edit→serving |
|---|---|---|---|---|
| plugin (votes) | | | | |
| api | | | | |

Reference (plan 104, pre-de-quantization): plugin 3443ms, api 3472ms total;
rebuild 1433/1467ms (production-mode one-shot).

**Attribution**: _(Step 5's branch, one paragraph)_

**Next lever filed**: _(issue/plan reference, or "none — handoff is free")_
