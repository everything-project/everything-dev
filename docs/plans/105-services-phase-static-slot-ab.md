# Plan 105: Decide the dev services phase — the static-slot A/B with honest readiness

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat 0e616a09..HEAD -- packages/everything-dev/src/services/dev/session.ts packages/everything-dev/src/services/dev/service-descriptor.ts packages/everything-dev/src/services/boot/readiness.ts host/src/routes/health.ts tests/regression/framework/fleet_test.go`
> If any of these changed since this plan was written, compare the "Current
> state" excerpts against the live code before proceeding; on a mismatch,
> treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (measurement-only on this repo's tree, but the verdict drives a default-topology change for every dev session)
- **Depends on**: none
- **Category**: perf
- **Planned at**: commit `0e616a09`, 2026-12-08
- **Feeds**: #1105 phase 3 (lead: "the serial services-phase waterfall — 77% of warm boot")

## Why this matters

The dev boot's services phase (parallel spawn → last unit ready) is the single
largest lever on dev boot: **17.7s of a 22.0s warm boot (77%)** in plan 104's
recording, and 11.9s of 16.5s (73%) in a second same-day recording of the same
14-unit composition. Plan 104 called it a "serial spawn→ready waterfall", but
the code shows spawn is **parallel** (`concurrency: "unbounded"`) and the boot
metrics prove it — all 14 units start within ~150ms of each other. What
spreads is **per-unit spawn→ready latency** (4.3s–11.9s warm), and the anatomy
inside that window (pnpm → every-plugin bin → serve import graph → HTTP listen
vs. first build emission, under ~38 concurrent bundler processes) is
unattributed.

The architecture fix already exists behind a flag: the static-slot dev
topology (#1212, PR #1426) replaces each backend's full dev serve with a
dependency-free static server plus a supervisor-sibling builder unit. It
measured fleet 61 → 49 processes and serve-side plugin initialization gone —
but **never recorded what it does to boot time**. The risk it could *hide*
rather than cut the cost is real: static slots report readiness as
spawn-alive, so the services phase metric would collapse even if the plugin
work moved to the host phase unchanged. This plan measures both topologies
with honest readiness signals and renders a keep-or-flip verdict with numbers.

## Current state

- `packages/everything-dev/src/services/dev/session.ts` — the dev session's
  spawn orchestration. The services phase spawns everything but the host
  concurrently, then spawns the host after:
  ```ts
  // session.ts:698-699
  const startGroup = (packages: string[]) =>
    Effect.forEach(packages, startUnit, { concurrency: "unbounded" });

  // session.ts:716-726
  const startupPhase = Effect.gen(function* () {
    const servicesStart = yield* Clock.currentTimeMillis;
    yield* startGroup(orderedPackages.filter((pkg) => pkg !== "host"));
    const hostStart = yield* Clock.currentTimeMillis;
    startupPhases.push({ name: "services", durationMs: hostStart - servicesStart });
    yield* startGroup(hostPackages);
    ...
  ```
- `packages/everything-dev/src/boot-metrics.ts` — the boot anatomy emitter
  (#1105 phase 1, PR #1416). At session-ready the session writes
  `.bos/boot-metrics.json` (mode, cold flag, `totalToReadyMs`, per-phase
  `durationMs`, per-service `startingMs`/`readyMs`) and prints the anatomy
  when `BOS_VERBOSE=1` (session.ts:769-782). `cold` is `previous === null` —
  the first boot of a session pair; a fresh clone is the full-price case.
- `packages/everything-dev/src/services/boot/readiness.ts:21` — local units
  poll readiness every 200ms; probe granularity does not explain the spread.
- `packages/everything-dev/src/services/dev/service-descriptor.ts` — unit
  minting. Backend slots run `pnpm run dev` (→ `every-plugin dev` → the
  every-plugin serve); `api`/`auth`/`ui` probe `/remoteEntry.js`, host probes
  `/health` (SERVICE_CONFIGS, lines 89-125). Plugin slot readiness is
  `/remoteEntry.js` too (line 462) — i.e. warm boots with fresh dists can
  serve it as soon as the serve's HTTP server listens.
- The static-slot reshape (#1212):
  - `service-descriptor.ts:180-228` — `staticSlotCandidates` reads
    `entry.dev?.mode === "static"` per slot, or the `BOS_DEV_STATIC` env
    filter (`"*"` or a comma list) when no authored flag is set.
    `applyStaticSlotPlan` (line 315, via `isHostPathSlotUrl`) skips
    host-path slots, and the whole reshape is skipped under `BOS_NO_WATCH=1`
    (checked inside `staticSlotCandidates`).
  - `service-descriptor.ts:253-305` — a static slot gains `builder:<slot>`
    (rspack `build --watch --mode development`) and, for folder-form ui,
    `builder-ui:<slot>` (rsbuild dev) supervisor-sibling units.
  - `session.ts:610-621` — builder units probe nothing: **readiness is
    spawn-alive**. This is the semantics trap this plan must measure around.
  - `packages/every-plugin/bin/every-plugin-static.mjs` — the thin server:
    node-builtin HTTP only, no tsx, no serve-module graph; serves dist when
    present (health always 200, RPC/API 501 by design — the host executes
    backends in-process).
- Honest readiness signal — `host/src/routes/health.ts:77-104`: `/health`
  reports `status: "ready" | "degraded" | "failed"` (ready = api router
  mounted + available), `plugins.loaded` (the loaded key list), and
  `plugins.failures`. A topology that reports boot-ready sooner but loads
  fewer plugins (or loads them later via the recovery loop) fails this check.
- The fleet gate — `tests/regression/framework/fleet_test.go`
  (`TestStaticSlotFleetGate`), run via `pnpm run test:regression:framework`:
  asserts the reshaped fixture fleet (thin serve + builder per backend slot,
  exactly 8 units) and zero serve-side initialize.
- Measured context (plan 104, recorded 2026-12-08): warm boot 22.0s — build
  103ms, services 17.7s, host 4.3s. A second same-day recording (13 backends,
  `.bos/boot-metrics.json` in worktree `t3-45bf9ed0`) read: total 16.5s,
  services 11.9s, host 4.6s, all units starting ≤154ms, spawn→ready spread
  4.3s (agent-connect) to 11.9s (auth). Same-day run-to-run variance is
  material → this plan records **n ≥ 3 boots per topology and compares
  medians**, never single runs.
- The ADR 0057 constraint for any authored-config edits: the `plugins` map
  never inherits between `bos.app.ts` and `bos.dev.ts` — an overlay that sets
  one plugin's field must re-declare the full map. The `BOS_DEV_STATIC` env
  path avoids this entirely, which is why this plan measures with the env
  flag, not authored edits.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Dev boot (verbose anatomy) | `BOS_VERBOSE=1 pnpm run dev` | session reaches ready; anatomy lines printed; `.bos/boot-metrics.json` written |
| Stop the stack | `bos kill` | tracked processes gone, ports free |
| Fleet gate | `pnpm run test:regression:framework` | all Go tests pass, incl. `TestStaticSlotFleetGate` |
| Dev regression suite | `pnpm run test:regression:http:dev` | all pass (boot, churn-adjacent, swap, health) |
| Churn arbiter (both legs) | `pnpm run test:regression:http:churn:dev` | plugin + api legs green |
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `docs/plans/105-services-phase-static-slot-ab.md` (this file — fill the
  Measured section and the verdict)
- `docs/plans/README.md` (this plan's status row only)
- A scratch `bos.dev.ts` change **only if** the env-flag path cannot flip a
  slot (see STOP conditions) — revert it before finishing unless the verdict
  is "flip", in which case record the follow-up instead of keeping the edit.

**Out of scope** (do NOT touch):
- Any source file in `packages/`, `host/`, `plugins/`, `api/`, `ui/` — this
  plan measures and decides; it does not implement the default flip.
- `bos.app.ts` — authored config; the A/B needs no authored edits.
- The dev loop's adopt machinery (plan 106's surface) and the db layer
  (plan 107's surface).

## Git workflow

- Branch: `perf/105-services-phase-ab`
- Commit style: conventional commits — e.g.
  `docs(plans): 105 — the static-slot services-phase A/B verdict`
- The tree should end this plan with **no source changes** (`git status`
  shows only `docs/plans/`).

## Steps

### Step 1: Record the default-topology baseline (n ≥ 3 boots)

1. `bos kill`, then `BOS_VERBOSE=1 pnpm run dev` and let the session reach
   ready. Note the anatomy lines (total, build, services, host) — this is the
   cold-ish boot of the pair.
2. `bos kill`, boot again twice more (warm boots). After each boot, copy
   `.bos/boot-metrics.json` aside (e.g. `/tmp/boot-default-{1,2,3}.json`).
3. After each boot completes, also run:
   `curl -s http://localhost:3000/health | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['status'], len(d['plugins']['loaded']), d['plugins'].get('failures'))"`
   (adjust the host port to what the session prints). Record status and the
   loaded count — the composition is 10 plugins + `api` + `auth`, so expect
   `ready` and **12** loaded keys, zero failures.
4. Fill the Measured section's default-topology table with all three boots
   (total / build / services / host / max per-service spawn→ready) and the
   /health verdicts.

**Verify**: three `.bos/boot-metrics.json` snapshots exist; each shows
`phases` with `services` and `host` entries; the /health checks report
`ready` with the full loaded set. If any boot reports failures, note which
slot — a pre-existing boot failure is a STOP condition only if it repeats on
all three boots.

### Step 2: Record the static-slot topology (n ≥ 3 boots)

1. `bos kill`, then boot with the env flip — no config edits:
   `BOS_VERBOSE=1 BOS_DEV_STATIC="*" pnpm run dev`.
2. Confirm the reshape took: the session's unit list should show
   `builder:<slot>` keys and the thin static serves (the boot log lines
   `📦 <name> static slot (dist + health)` from the static bin), not
   `🚀 <name> dev server`. The boot anatomy's service rows will now include
   the builder units.
3. Repeat boots ×3 (cold-ish first, then two warm), snapshotting
   `boot-metrics.json` each time and running the same /health check. Static
   slots are spawn-alive ready, so the honest read is the /health verdict
   plus the churn suite in Step 3, not the services phase alone.
4. Fill the Measured section's static-topology table.

**Verify**: three snapshots; each /health check reports `ready` with the same
loaded count as Step 1 and zero failures. If /health reports fewer loaded
plugins or `failures` entries, record them — do not proceed to the verdict.

### Step 3: Run the correctness gates under the static topology

The regression suites spawn their **own** stacks (`TestMain` →
`regtest.Start(nil)` in `tests/regression/http/main_test.go`; the framework
suite likewise) — they do not attach to the Step-2 session, and an inline
env prefix on a previous command does not persist. Export the flip so every
suite's spawned stack boots the static topology (that is the intent):

```sh
export BOS_DEV_STATIC="*"
```

1. Run the churn arbiter: `pnpm run test:regression:http:churn:dev` — both
   legs (plugin, api) must pass: static slots are still local adoptable
   dists, so the host's dev adopt must keep working.
2. `pnpm run test:regression:framework` — `TestStaticSlotFleetGate` and the
   rest of the framework suite must pass.
3. `pnpm run test:regression:http:dev` — the dev:ssr regression suite must
   pass.

**Verify**: all three commands exit 0 with `BOS_DEV_STATIC` exported (the
framework suite's fleet gate only passes when the reshape actually engaged —
it asserts the thin-serve + builder fleet shape).

### Step 4: Render the verdict and record it

Compare medians across the two tables. Pre-registered decision rule:

- **Flip is favored** iff: static median total-to-ready improves ≥ 20% over
  the default median, AND every /health check in Step 2 matched the default's
  loaded count with zero failures, AND all Step 3 gates were green.
- **Anything else** → verdict is "keep the default" and record why (e.g.
  "the waterfall moved into the host phase — host went 4.6s → 12s"), which is
  itself the evidence the next lever needs (per-unit startup attribution).

Write the verdict into this file's Verdict section with both tables inline,
and update the plan's row in `docs/plans/README.md`. If the verdict is
"flip", the follow-up (descriptor default change + ADR amendment + authored
docs) is a separate plan — record that as the next step here, do not
implement it.

### Step 5: Leave the tree clean

`bos kill`; ensure `git status` shows only `docs/plans/` modifications. If a
scratch `bos.dev.ts` edit was ever made, revert it (`git checkout bos.dev.ts`).

**Verify**: `git status --porcelain` lists only paths under `docs/plans/`.

## Test plan

No new tests — this plan consumes existing gates (fleet gate, churn arbiter,
dev regression suite) and produces a recorded measurement. The follow-up
default-flip plan (if verdict says flip) carries its own test plan.

## Done criteria

- [ ] Measured section filled: 3 boots × 2 topologies with phases and
      max per-service spawn→ready, plus /health verdicts
- [ ] All three correctness gates run green under the static topology
      (recorded in the Measured section with the date)
- [ ] Verdict section states flip-or-keep against the pre-registered rule
- [ ] `git status --porcelain` touches only `docs/plans/`
- [ ] `docs/plans/README.md` status row updated (DONE or BLOCKED with reason)

## STOP conditions

Stop and report back (do not improvise) if:

- `BOS_DEV_STATIC="*"` does not reshape the boot (no `builder:<slot>` units,
  no static-serve log lines) — the reshape trigger may have changed; compare
  `staticSlotCandidates` against the drift check before anything else.
- Any static-topology boot ends with /health failures or a smaller loaded
  set than the default topology's — record the numbers and stop; a topology
  that loses slots is not a perf candidate.
- The churn legs fail under the static topology — the adopt machinery's
  interaction with static slots is a correctness bug, not a measurement.
- A boot never reaches ready (readiness deadline exceeded) in either
  topology on all three attempts.

## Maintenance notes

- The verdict feeds #1105 phase 3's acceptance (prioritized plans with
  measured impact) and supersedes plan 104's lead-1 framing ("serial
  waterfall") with the parallel-spawn fact — cite the Measured tables, not
  the old wording.
- If the verdict is "keep": the per-unit startup anatomy (pnpm → bin → serve
  imports → listen) is the next measurement target; file it as its own plan
  with the numbers from Step 1 as the premise.
- `boot-metrics.json` is gitignored (`.bos/`) — the tables in this file are
  the durable record; re-record after any topology or composition change.
- The fleet gate (≤26-bar shape) already enforces the static fixture's unit
  count; any default flip must keep `TestStaticSlotFleetGate` as its guard.

## Measured

_(executor fills — default topology: 3 boots; static topology: 3 boots; then
the verdict)_

| topology | boot # | total | build | services | host | max spawn→ready | /health |
|---|---|---|---|---|---|---|---|
| default | 1 | | | | | | |
| default | 2 | | | | | | |
| default | 3 | | | | | | |
| static | 1 | | | | | | |
| static | 2 | | | | | | |
| static | 3 | | | | | | |

Correctness gates under static: churn ______ · fleet ______ · dev:ssr ______

**Verdict**: _(flip / keep, one paragraph of why with the median numbers)_

**Next step recorded**: _(only if flip — the follow-up plan's name)_

## Measured (reference: the recordings this plan was written from)

Plan 104 (2026-12-08; its "12-plugin composition" wording — the composed set
is 10 plugins + api + auth + ui + host): warm 22.0s = build 103ms +
services 17.7s + host 4.3s; cold 31.2s = build 6.1s + services 24.1s + host
7.1s. Second same-day recording (13 backends, `t3-45bf9ed0` boot-metrics):
warm 16.5s = build 131ms + services 11.9s + host 4.6s; per-unit spawn→ready
4.3–11.9s with all units starting ≤154ms. Run-to-run variance on the same
machine and day is ~5.5s — hence the n ≥ 3 medians rule.
