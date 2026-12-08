# formal/conform — the model-to-code link

`everystate conform` checks that a **recorded real-stack run is a legal
behavior of a spec** — the tier between `model-checked` (the design, exhaustively
within its bounds) and `journey-tested` (the sampled suite). A green conform
proves the recorded run maps into the model; the hand-written interleaving
assertions that only duplicated that proof become deletable (#1369's bucket b).

## Traces

`traces/*.jsonl` — JSON Lines recorded from real-stack suites (the emitter
calls live in the suites, env-gated):

| Trace | Recorded from | Spec | Hidden |
|---|---|---|---|
| `dev-session-orphan.jsonl` | `tests/regression/framework` `TestOrphanedSessionForceExits` (orphan watchdog force-exit after the wrapper dies) | [DevSession.tla](../specs/DevSession.tla) | 0 |
| `dev-session-graceful.jsonl` | `TestSignalQuitKillsEverything` (SIGTERM: spawn → ready → quit → finish) | DevSession.tla | 2 |
| `snapshot-swap.jsonl` | `host/tests/unit/serving-swap-under-traffic.test.ts` (swap under traffic: two adopts, in-flight requests, shadow-flip) | [SnapshotSwap.tla](../specs/SnapshotSwap.tla) | 2 |
| `init-boot.jsonl` | a real `bos dev` boot of the confined death-contract fixture (the boot lane: env sync → probes → seed → spawn), recorded via the `BOS_CONFORM_BOOT_TRACE` emitter in `boot.ts` | [InitBoot.tla](../specs/InitBoot.tla) (`InitBootNoSeed.cfg` — the fixture declares no seed) | 2 |

Each trace line is an observation:
`{"action": "<spec action>", "params": [...], "state": {...}}` — the first line
is the initial state (empty = the spec's `Init`). The `state` snapshots pin the
variables the suite actually observed, so the conform checker cannot fill the
unlogged gaps with steps the real run never took. `hidden N` is the number of
unlogged spec steps allowed between observations — the suites observe coarse
events, the model's internal steps in between are hidden; the budget lives in
[run.mjs](run.mjs) next to each trace.

## Running

```sh
node formal/conform/run.mjs              # every trace against its spec
node formal/conform/run.mjs DevSession   # one spec's traces
```

Exit 0 = every trace conforms; a nonconformity (exit 20), a malformed trace
(21), or an invariant violation of the config (12) fails the job. The
CI `formal-conform` job runs the runner on **every PR** — the link is checked
whatever the diff touches.

## Recording a trace

Set the emitter's env and re-run the suite:

```sh
cd tests/regression/framework
BOS_CONFORM_TRACE=<abs path>/dev-session-orphan.jsonl go test -count=1 -run TestOrphanedSessionForceExits

cd host
BOS_CONFORM_TRACE=<abs path>/snapshot-swap.jsonl npx vitest run tests/unit/serving-swap-under-traffic.test.ts
```

Use an absolute path — the Go tests resolve relative paths from the go test
process's working directory, which is not the repo root. After re-recording,
re-tune the trace's hidden budget in run.mjs (the runner is where it lives).

## What conform cannot prove

A conforming trace is one recorded run mapped into the model — it does not
re-run the model checking, and it is only as honest as the state the suite
observed and pinned. A trace whose observations are too coarse (few pinned
variables) admits many behaviors; the `hidden` budget is the knob, and the
runner's per-trace setting is the recorded assertion of how much honesty the
observation density buys.
