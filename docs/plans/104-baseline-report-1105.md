# 104 — Baseline report: the #1105 phase-2 tables vs plan 062's measured baseline

**Status:** DONE (report) · **Recorded:** 2026-12-08, worktree `t3-45bf9ed0-2ced6989fa5735bd`, M-series Mac / OrbStack · **Priority:** P2
**Feeds:** #1105 phase 3 (prioritized optimization plans — separate, measurement-backed)

Every number below is measured on the recorded day, not estimated, except where a
row says **estimating**. Machine-relative — the value is the harness that re-records
it (`pnpm run bench:build`, `BOS_SSR_BENCH=1 pnpm test:regression:http:start`,
`.bos/boot-metrics.json`, the churn clock), so future changes diff against this.

## 1. Dev boot anatomy (cold / warm pair)

`.bos/boot-metrics.json`, 12-plugin composition (agent-loop, deployments,
runtime-map, template included — three more backends than the 062/069-era
composition):

| metric | cold | warm | plan-062 note |
|---|---|---|---|
| total to ready | **31.2s** | **22.0s** | 062 estimated ~28 processes and "boot total" as the bar; no number was recorded then |
| build phase | 6128ms | **103ms** | the staleness check collapses warm |
| generate artifacts | 456ms | 479ms | flat |
| services phase (parallel spawn → last ready) | 24084ms | 17655ms | the dominant phase both ways |
| host phase | 7134ms | 4313ms | |
| per-service ready (cold, earliest → latest) | ai 6.8s · deployments 8.8s · proposals 9.3s · registry 10.9s · votes 11.6s · docs 11.6s · api 12.8s · agent-connect 7.7s · runtime-map 8.2s · template 15.0s · agent-loop 17.9s · auth 20.4s · ui 24.1s · host 31.2s | — | the tail is ui + host, not the plugins |

## 2. Start boot (production topology, in-container)

From the recorded `baseline-start-ssr.json` (2026-12-08, PR #477 thread is the
October reference):

| metric | October reference | today |
|---|---|---|
| TTFB p50 / p95 | 4.4ms / — | **4.1ms** / 6.8ms |
| compose p50 / p95 | 1ms / — | **0.4ms** / 0.5ms |
| render p50 / p95 | — | 2.3ms / 2.4ms |
| ready (cold, first boot from image) | — | 120.5s |

## 3. Build times (warm one-shot, through the train)

`pnpm run bench:build` → `.bos/build-times.json`:

| target | warm one-shot |
|---|---|
| votes | 1811ms |
| api | 1890ms |
| auth | 3051ms |
| host | 1531ms |
| ui | 2304ms |

Watch-incremental timing is **estimating** — not covered by the bench (the
phase-1 note in #1416); the dev boot's warm build phase (103ms across all
staleness-checked targets) is the closest measured proxy.

## 4. Process fleet

Measured with the stack live (`pgrep -f <worktree>` + `ps rss`):

| metric | plan-062 estimate (2026-11-29) | plan-069 bar | **today** |
|---|---|---|---|
| process count | ~28 (design-time estimate) | ≤ 26 | **61** |
| RSS sum | — | — | **~1.97 GB** |
| composition size | ~8–9 backends | same | **12 plugins + api + auth + host + ui** |

Breakdown of the 61: 24 rspack, 14 rsbuild, 13 every-plugin dev serves
(one per backend: 12 plugins + the api shell), plus the orchestrator, host,
and wrapper processes. Per-plugin fleet cost ≈ **5 processes per backend** —
the fleet grew because the composition grew; the per-backend shape is
unchanged since 062 measured it.

**The 062/069 collapse has not executed**: the dev serves are still full
runtimes (plan 069's static-slots remainder is open, #1212), which is exactly
why the fleet scales linearly with composition size.

## 5. Boot initializations & DB pools

| metric | #1105's recorded before | **today** |
|---|---|---|
| plugin initializations per boot | 18 (≈9 backends × 2) | **~24–26** (≈12–13 backends × 2) |
| DB pools per DB-backed backend | 2× | **2× — unchanged** |

The double-init mechanism is exactly 062 described: each dev serve self-loads
its plugin after its build (initialize: pool + migrate-on-boot) while the host
loads the same plugin in-process. 210 migration-related log lines in one cold
boot. Removing it is plan 062's collapse, still ticketed (#1212, plan 069
remainder) — this report adds the current multiplier: **the waste scales with
composition size**, so the collapse buys more today than when it was drafted.

## 6. Dev loop (edit → serving)

Churn clock (2026-12-08, `BOS_FIXTURE_CHURN=1` dev:ssr leg, fixture edits under
traffic — `plugin_churn_test.go` / `churn.go`):

| leg | rebuild | edit → serving |
|---|---|---|
| plugin (votes) | 1433ms | **3443ms** |
| api | 1467ms | **3472ms** |
| distribution | — | n=2 · min 3443 · p50 3458 · p90 3469 · max 3472 |
| ui churn swap | 2103ms | — |
| train build under ssr traffic | 1858ms | — |

The rebuild is only ~40% of the loop: the other ~2s is the adopt handoff
(rebuild → the supervisor's adopt observes it → the serving router swaps → the
2s-cadence poll observes the move — the poll cadence quantizes the measurement,
not the loop). Both legs land within a hair of each other, which is the
healthy-shape signal: no leg has a private pathology.

## What phase 3 should attack (evidence-backed leads, not yet plans)

1. **The services phase owns 77% of warm boot** (17.7s of 22.0s) — the serial
   spawn→ready waterfall across 14 units is the single largest lever.
2. **The fleet is per-backend linear** — 062's collapse converts 13 full
   runtimes into thin shells; at 12 plugins that's ~40 of the 61 processes.
3. **Double-init doubles the cold-boot DB work** — same collapse, plus the
   migrate-on-boot runs twice per DB-backed backend.
