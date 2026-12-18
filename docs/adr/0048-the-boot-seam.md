# 0048 — The boot seam: one supervision core, policy as data

Date: 2026-11-23
Status: Accepted (2026-11-27 — the boot-seam migration, tickets 04–06 of `.scratch/deploy-hardening/`; plan: docs/plans/boot-seam.md; amended 2026-12-16 — the dev restart policy is named data and §3's jitter is real, [#1580](https://github.com/everything-project/everything-dev/issues/1580); amended 2026-12-17 — tree-scoped kills, teardown-gated restarts, parent liveness, ui static degradation, [#1734](https://github.com/everything-project/everything-dev/issues/1734); amended 2026-12-17 — the unit parent-death edge is a supervisor pipe, [#1771](https://github.com/everything-project/everything-dev/issues/1771))

## Context

The dev/start process model has no decision record. Two boot flows (`bos dev`,
`bos start`) share one session module that serves two topologies: dev
supervises N child processes; start boots an in-process Module-Federation host
inside the container's PID 1 and probes remote URLs. Behavior accumulated
without ever being decision-recorded: failed starts were swallowed into a
dummy `ProcessHandle` (`waitForExit: Effect.never`), readiness was a hybrid of
HTTP probes and stdout regex (`readyPatterns`/`errorPatterns` — any line
containing "error" flipped a service's status), `waitForExit` had no consumer,
there was no restart policy, and SIGTERM escalation existed twice (the
session's `armForce` ladder and `bos kill`'s). The 2026-11-20 rc.46 incident
made the cost visible: a host that died in the first second kept the container
alive for the smoke's full 240s deadline, and the fix (#918) added the first
mode-conditional branch to a module already serving two masters.

A design-it-twice exercise (four independent target designs) converged on one
skeleton: a single supervision core with a tolerant/strict policy and thin
adapters, dummy handles eliminated, one escalation ladder, readiness by HTTP.

## Decision

**1. One module, one seam.** `services/boot` exposes `bootRuntime(spec) →
BootSession` and `sessionTable(dir)` (the `bos ps`/`bos kill` contract).
Everything else — spawners, readiness, escalation, rendering, the MF host
sequence — is implementation.

**2. Unit invariants.** Every unit reaches `ready`, `failed`, or `down` — no
fourth silent state. A failed start never yields a handle. Scope close is
teardown (one escalation ladder, registry unregister, log flush).

**3. Policy as data, per mode.**

- `dev` — tolerant: a failed unit is renderer state, then an automatic
  restart bounded by a retry `Schedule` (exponential ×3, jittered), then a
  loud `failed`.
- `start` — strict: any start failure or readiness deadline fails the session
  with `BootFailure` (names the units); `runApp` maps it to exit 1. **The
  container's exit code is the boot verdict** — the deploy smoke's exit watch
  is the consumer. Production never restarts.
- Production never restarts. Restarts exist to keep development flow, not to
  mask failures.

**4. Readiness is HTTP-only.** Each unit's readiness is an HTTP probe against
its `readinessPath`/URL with a deadline. Stdout regex is display
classification only, never boot-blocking. Service authors must expose a
pollable URL — fail-loud replaces string-matching (the "log text as
interface" bug class: the service-start string contract, the cause-chain
severance, the regex readiness — three instances in one week).

**5. The unit seam.** `Supervisor` (a `Context.Service`) spawns units by
`_tag`-discriminated payload — `process` (child `pnpm run dev`), `host-module`
(the MF sequence, console patching inside), `probe` (readiness-only) — and
returns a `UnitHandle` (`events` stream, self-escalating `terminate`). Three
real adapters (child, in-process, scripted-test): the two-adapter rule holds.
The word "kind" is retired from this domain: the `_tag` variants are the
names. "Slot" is rejected — retired vocabulary per GLOSSARY.md.

**6. The boot consumes a verified composition.** `BootSpec.config` is already
resolved by the control plane (`startBootstrap`); the boot never resolves from
the registry (ADR 0043 becomes literal). Byte-level verification (SRI, chain
walk) stays inside the host-module adapter — the runtime still verifies what
it serves.

## Consequences

- ~700+ lines deleted: `ProcessHandle`, `ProcessCallbacks`, `waitForExit`,
  dummy handles, `AppOrchestrator`, `DevSessionData`, `StartSummary`,
  `detectStatus` and every regex pattern list, the `force`/`armForce`/
  `disarmForce` trio, `STARTUP_ORDER`, `DevSessionDeps`, the second SIGTERM
  ladder, both duplicated readiness loops.
- The boot model becomes unit-testable without spawning anything
  (`SupervisorScriptedLive`).
- Development gains industry-expected crash recovery; production gains a
  guaranteed exit contract.
- ADR 0016 amended: pipeline intake is the Supervisor event stream; the
  "readiness keeps matching raw lines" carve-out is deleted. ADR 0021
  amended: PID 1 boots exactly one `host-module` unit; exit-verdict is
  interface-guaranteed. ADR 0043 amended: `BootSpec` is the runtime plane's
  only input.
- Accepted costs: every service must expose a pollable readiness URL
  (fail-loud contract on service authors); third-party logging inside the
  MF-loaded module stays routed through the in-process adapter's console
  patch (locality fix, same behavior); mode knobs (`interactive`, `noLogs`)
  stay env-tier, never `BootSpec` fields.
- Readiness windows assume warm builds; `BOS_READINESS_DEADLINE_MS` stretches
  every unit's window for a cold first boot on a loaded machine without
  moving the defaults.

## Amendment (2026-12-16): the dev restart policy is named data ([#1580](https://github.com/everything-project/everything-dev/issues/1580))

§3's dev schedule is now a named record: `RestartPolicy` (`maxRestarts`,
`backoffMs`, `jitterFraction`) on the dev session options
(`DevSessionDeps.restartPolicy`), applied per unit — defaults 3 restarts,
1 s base backoff, ±25% equal jitter. The failure policy is named beside it:
dev is **tolerant** — a failed unit consumes its own restart budget and its
siblings are never cancelled (Turborepo's `--continue=always` plus a
per-unit budget); `start` remains **strict** — any failure fails the
session. Both were already the behavior; the record now names them and the
session options carry them, so tuning is data rather than a constants edit.

This amendment also settles what §3 promised and the migration never built:
the restart delay had been doubling deterministically, not jittered. The
jitter is implemented rather than amended away — each delay is the
exponential schedule spread by equal jitter (±`jitterFraction`), keeping the
schedule's shape while de-synchronizing the lockstep respawn a shared
dependency's death would otherwise cause across a stack's units.

## Amendment (2026-12-17): the unit lifecycle contracts — tree-scope kills, teardown-gated restarts, parent liveness ([#1734](https://github.com/everything-project/everything-dev/issues/1734))

Three supervision contracts tightened after a fresh watch-mode session could
not boot: the ui builder died by signal under the session supervisor, the
pump restarted it into the teardown window, and the orphan watcher then tore
the whole session down.

**Kills are tree-scoped, not group-scoped.** A unit's process tree is not
one process group: pnpm re-leaders a fresh group for the script shell it
spawns, so the unit's serving descendants (an rsbuild dev server, a watcher)
live in process groups the unit handle's pid never names. Group-scoped kills
at the handle pid reach only the outermost wrapper — teardown depended
entirely on pnpm's reaper-shell cascade. `terminate` now enumerates the
descendant ppid closure at kill time (`descendantGroupIds`) and signals every
group in it, escalating TERM → KILL; `reapTree` is the sync form for the
force path and live-session kills. `reapGroup` keeps the already-exited
case: a dead leader's group id is still reachable, its reparented
descendants are not.

**Restarts never spawn into the teardown window.** A unit exit during
shutdown used to schedule a backoff respawn that fired while the finalizers
ran, adding a handle after the terminate loop's snapshot — a tree the
session then abandoned (observed live: `restarting (attempt 1)` printed
after `[Dev] Shutting down...`). The shutdown flag now gates both the
pump's restart scheduling and `startUnit`, and the finalizer sweeps handles
added after its snapshot.

**Parent liveness is the orphan contract.** The session's and the dev
server's parent-death watchers used to fire on any `ppid` change, and a
`ppid` change is not a death: supervisor spawn chains (agent harnesses,
wrappers that re-exec or reparent after spawn) change a child's ppid while
the real parent lives. Both watchers now fire only when the original parent
pid is no longer alive (`kill(pid, 0)` probe, EPERM counts as alive) — an
explicit parent-liveness contract rather than a change detector.

**A dev ui that exhausts its budget degrades to static serving.** Instead of
leaving the ui dark at `maxRestarts`, the local dev ui respawns once in the
proven no-watch shape (`dev:built`, `BOS_NO_WATCH=1` — one-shot build, the
built dist served on the same port). Its next exit takes the ordinary
stay-down path; every other unit keeps its loud, visible failure.

## Amendment (2026-12-17, second): the unit parent-death edge is a pipe ([#1771](https://github.com/everything-project/everything-dev/issues/1771))

Liveness polling remains only where no pipe can exist — the session
orchestrator watching the user's shell. For spawned units the contract is
the supervisor death pipe: `spawnDevProcess` passes fd 3, writes a one-byte
handshake, and holds the write end; the unit arms its watcher on the
handshake (marker env + a pipe-like fd 3 + the byte — an unrelated
inherited fd 3 never arms it) and shuts itself down on EOF, milliseconds
after the supervisor's death. Polling a pid cannot miss a death by more
than its interval and cannot tell death from reparenting; the pipe is push,
exact, and survives wrapper layers by fd inheritance. This is what makes
`kill -9 bos dev` self-cleaning: every unit's tree tears itself down, and
the next session's orphan preflight has nothing to find.

## Amendment (2026-12-18, third): the session's parent watch is layered — pipe first, poll only where a parent is watchable

The session orchestrator's liveness poll shipped with a `pid <= 1 → dead`
guard borrowed from the kill paths' "never signal init" shape — and in a
liveness predicate the constant inverts: a runtime container's `bos start`
is a child of the pid-1 entrypoint, so every boot armed the orphan watch
against a live init and force-exited ~200 ms in. The deploy train's smoke
gate caught it (the 2026-12-18 run failed at the boot gate; production
stayed on the rolled-back pointer), but every runtime boot was broken.

The contract is now layered, and the launcher side of the death pipe has one
home — `everything-dev/dev/supervise` (`spawnSupervised`), shared by the
unit spawner, the container entrypoint, and future supervisors:

- **The pipe arms wherever a launcher provisioned it**, including a pid-1
  entrypoint. The container boot now spawns `bos start` supervised, so the
  session's teardown on launcher death is exact even where a pid-based watch
  cannot judge.
- **The liveness poll arms only where a watchable parent exists** (`ppid >
  1`): a shell or harness whose death `kill(pid, 0)` can verify.
- **No pipe and `ppid ≤ 1` arms nothing** — a deliberately detached session
  (reparented to init) cannot be orphaned further, and the kernel owns a pid
  namespace's teardown.

The kill paths' `pid <= 1` guard keeps its original meaning — never signal
init — but it is no longer copied into liveness predicates.
