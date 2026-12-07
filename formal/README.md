# formal/ — the spec home

The TLA+ models of this repo's concurrency-critical subsystems, checked with
[everystate](https://github.com/mattzcarey/everystate) (a TLC-compatible model
checker, no Java needed). Ratified by [ADR
0068](../docs/adr/0068-formal-verification-program.md); the pilot narrative and
the model-checker precedent live in [ADR
0067](../docs/adr/0067-route-composition-formal-verification.md).

Layout: one module per subsystem (`specs/`), a `.cfg` per design variant, the
source-of-truth and every abstraction documented in the module header, and the
mapping table (spec action ↔ source line range) per the ADR 0067 convention.
`conform/` (the trace logger + runner, #1372) and `traces/` (recorded real-stack
runs) arrive with their tickets.

| Spec | Models | Verdict |
|---|---|---|
| [DevSession.tla](specs/DevSession.tla) | the dev-session lifecycle: processes, pid registry, orphans, kill (#1370) | **holds** (shipped claims) + two #1275 hazards formalized — see Results |
| [SnapshotSwap.tla](specs/SnapshotSwap.tla) | the host snapshot swap under traffic: adopt transaction, shadow-flip, in-flight requests, hold, reconciler (#1371) | **holds** (all C7 claims check) — the split and no-clear anti-patterns violate by design |
| [PgliteLock.tla](specs/PgliteLock.tla) | the cross-process PGlite data-dir lock | **finding** — the shipped rename-steal admits a double-hold |
| [PortBlocks.tla](specs/PortBlocks.tla) | dev-session port block allocation | **holds** — all ADR 0012 claims check |
| [ReleaseTrain.tla](specs/ReleaseTrain.tla) | the single release/deploy train | **holds** — all claims check; the swallowed merge design violates liveness |
| [Registry.tla](specs/Registry.tla) | the shared pid registry as a read-modify-write file | **holds** — the naive unlocked write loses updates |
| [RouteGraph.tla](specs/RouteGraph.tla) | cross-source route-composition precedence | **holds** — the shipped semantics verify clean |

## Running

```sh
cd formal/specs
npx everystate -config PgliteLock.cfg PgliteLock.tla -workers auto        # the shipped lock design
npx everystate -config PgliteLockNaive.cfg PgliteLock.tla -workers auto   # the rm+re-create anti-pattern
npx everystate -config PgliteLockFixed.cfg PgliteLock.tla -workers auto   # the fix direction
npx everystate PortBlocks.tla -workers auto
npx everystate -config Registry.cfg Registry.tla -workers auto            # the flock-serialized registry
npx everystate -config RegistryNaive.cfg Registry.tla -workers auto       # the unlocked lost-update
npx everystate -config ReleaseTrain.cfg ReleaseTrain.tla -workers auto    # the real train
npx everystate -config ReleaseTrainNaive.cfg ReleaseTrain.tla -workers auto
npx everystate RouteGraph.tla -workers auto                               # current semantics
npx everystate -config RouteGraphPrecedence.cfg RouteGraph.tla -workers auto
npx everystate -config RouteGraphNoCoreFirst.cfg RouteGraph.tla -workers auto
npx everystate -config RouteGraphNoCoreFirstPrecedence.cfg RouteGraph.tla -workers auto
npx everystate -config DevSession.cfg DevSession.tla -workers auto        # shipped design
npx everystate -config DevSessionChildPids.cfg DevSession.tla -workers auto  # readygated fix direction
npx everystate -config DevSessionLeaky.cfg DevSession.tla -workers auto   # the #1275 leak shape
npx everystate -config SnapshotSwap.cfg SnapshotSwap.tla -workers auto    # shipped swap-under-traffic
npx everystate -config SnapshotSwapSplit.cfg SnapshotSwap.tla -workers auto  # two-step flip (anti-pattern)
npx everystate -config SnapshotSwapNoClear.cfg SnapshotSwap.tla -workers auto  # commit without clearing (anti-pattern)
```

Exit codes: **0** — model checking completed, no error found (pass). **12** —
a safety invariant is violated (the counterexample trace is in the output).
**13** — "Temporal properties were violated", a liveness violation. Any other
nonzero exit is an infrastructure failure (parse, semantic analysis,
exhaustion) — treat as red, not as a finding.

Two kinds of cfg exist: the **shipped-design** variants (must pass — they gate,
and the CI job runs exactly those) and the **designed-violation demonstrations**
(the naive/leaky/first-wins variants whose red exit *is* the recorded finding —
they are the mutation net that proves the checker distinguishes the semantics;
they never gate green). The CI gate list lives in `.github/workflows/ci.yml`
(job `formal-models`).

## Results

| Run | Result | States |
|---|---|---|
| PgliteLock (`Mode = "rename"`, shipped at the time) | `NoTwoLiveHolders` **violated**, depth 9 | 4,558 distinct |
| PgliteLock (`Mode = "naive"`, rm + re-create) | `NoTwoLiveHolders` **violated**, depth 9 | 3,457 distinct |
| PgliteLock (`Mode = "fixed"`, atomic check + rename) | **pass** | 3,370,544 distinct, depth 29 |
| PortBlocks | **pass** (5 invariants + liveness) | 114,256 distinct, depth 27 |
| Registry (flock) | **pass** | — |
| Registry (naive unlocked) | `RegistrationSurvives` **violated** | — |
| ReleaseTrain (hand merge) | **pass** (7 invariants + liveness) | 205 distinct, depth 24 |
| ReleaseTrain (swallowed merge event) | `NoStrandedRelease` **violated** (liveness) | 126 distinct, depth 23 |
| RouteGraph (current semantics) | **pass** (9 invariants) | 32,387 distinct |
| RouteGraph (`PeerMode = "first-wins"`) | `DeterministicWithoutPluginSort` **violated** | 12,468 distinct |
| RouteGraph (`CoreFirst = FALSE`) | `CoreWinsPreserved` **violated** | — |
| DevSession (shipped) | **pass** (3 invariants + OrphanReaped / QuitCompletes liveness); `NonEmptyChildPidsMeansReady` excluded — violated by the shipped write schedule, see the finding | 3,108,456 distinct, depth 18 |
| DevSession (`RecordMode = "readygated"`) | **pass** — incl. `NonEmptyChildPidsMeansReady` | 7,249,608 distinct, depth 19 |
| DevSession (`DetachWatchers = TRUE`, the #1275 leak shape) | `OrphanReaped` **violated** (liveness), depth 6 | 273,433 distinct |
| SnapshotSwap (shipped) | **pass** (3 invariants + AdoptEventuallySettles / RequestsComplete / HeldResolves liveness) | 27,384 distinct, depth 15 |
| SnapshotSwap (`Mode = "split"`, two-step flip) | `NoMixedCapture` **violated** | — |
| SnapshotSwap (`Mode = "noclear"`, commit without clearing) | `HeldResolves` **violated** (liveness) | 33,984 distinct |

## Findings

### The snapshot swap's shadow-flip checks clean; the guarantees rest on ONE atomic Ref write (#1371)

[SnapshotSwap.tla](specs/SnapshotSwap.tla) models the host's swap-under-traffic
surface — the watch tick, the permit-serialized adopt transaction (derive →
pre-warm → verify → swap-or-hold), the atomic serving swap with the replaced
state's cache release, in-flight request captures, the coherence hold's
ledger, and the reconciler's commit. Three results:

**1. Every C7 claim checks over the whole bounded space.** With the shipped
design (one atomic Ref write; the Semaphore(1) permit modeled as a single
transaction state machine), `CoherentServing`, `NoMixedCapture`,
`SingleServingPrimed`, and the three liveness properties hold: no request
captures a half-applied generation, every in-flight request completes against
its capture, live caches never exceed the serving generation plus the
transaction's pre-warm target, the transaction never wedges, and a held
coordinator resolves once the pointer settles — the replacement boots the
published generation whole and clears the ledger.

**2. The guarantees are exactly one Ref write deep.** The split variant
(config flipped, caches flipped a step later — what the single Ref write
exists to prevent) violates `NoMixedCapture` in the swap window: a request
arriving between the two steps captures config from the new generation and
caches from the old. The model pins WHY the swap is one write, not a style
preference.

**3. The reconciler's clear-on-commit is load-bearing.** The no-clear variant
(the commit that forgets `clearPendingRestart`) violates `HeldResolves`: the
ledger survives the commit and the replacement loops. The shipped code's
ledger-clear (:125-133) is what makes "a held coordinator cannot wedge the
host forever" true — and under infinite re-publishing the operator can re-hold
forever, which is why the property is conditioned on the pointer settling
(`[]( ([](published = p) /\ held) => <>~held )`).

No counterexample against the real implementation — the shipped design checks
clean; the violations are the two anti-patterns the design already refuses.

### The dev session's orphan-freedom rests entirely on the child-side watchdog (#1370, #1275)

[DevSession.tla](specs/DevSession.tla) models the session lifecycle — boot,
spawn, incremental `childPids` registry writes, the SIGTERM → 5s → SIGKILL
escalation, the child-side ppid watchdog, boot-time adoption of a dead
session's orphans, and crash. Three results:

**1. The shipped design's own claims check.** With every spawned process in the
session's process group and running the ppid watchdog (`DetachWatchers =
FALSE`), all three invariants and both liveness properties hold over 3.1M
distinct states: a quitting session always finishes its teardown, and a child
whose session died (crash or quit) is eventually reaped. The reaping guarantee
is carried by the **watchdog alone** — boot-time adoption is modeled unfair
(a new boot may never come), and liveness still holds.

**2. The guarantee is enforced by convention, not by the machinery.** One
spawned process outside the group with no watchdog (`DetachWatchers = TRUE` —
the shape #1275 observed: rspack slot watchers surviving teardown, PPID 1,
accumulating 2 → 8 across runs) has **no path to death in the machinery**:
group-targeted kills don't reach it, it is absent from `childPids` so adoption
never targets it, and it runs no watchdog. `OrphanReaped` is violated at depth
6 — both sessions crash, one detached watcher remains, and the state can only
stutter. Fix directions: spawn every descendant into the session's group, or
reap by port (`lsof`-based, as the test harness already does) rather than only
by registry membership.

**3. `childPids` writes diverge from the naive contract — closed at the
consumer.** `syncChildPids` (session.ts:634-644) writes the map
**incrementally after every spawn**, so a consumer that treated a non-empty
map as full-boot readiness would fake readiness from a half-boot —
`NonEmptyChildPidsMeansReady` is violated by the shipped write schedule. The
real consumer already handles this: `awaitRegistryEntry`
(tests/regression/framework/stack.go) polls `entry.Ready &&
len(entry.ChildPids) > 0` and its comment documents the incremental-write
rationale (landed in #1270, before this model was written). The readygated
config (`RecordMode = "readygated"` — the complete map written once at
`markSessionReady`) additionally proves the write-side alternative checks:
either shape closes the false-ready class. #1275 hazard 2's remaining open
half is hazard 1 (the detached watcher).

### The PGlite lock's steal has a reachable double-hold

[lockfile.ts](../packages/everything-dev/src/db/lockfile.ts) guards the
invariant that motivated issue #787: two live PGlite instances on one data dir
silently corrupt committed data, so at most one live process may hold the dir.
The model finds a reachable interleaving where two live processes hold the same
dir:

1. p2 calls `takeDataDirLock`, its exclusive create loses (EEXIST), and
   `readHolder` returns p1's record - stale, p1 is dead.
2. p2 is descheduled across the `await` boundary between the read and the
   rename. During the stall: p1 releases and stops holding, p3 takes the dir
   and legitimately creates its own live lock record.
3. p2 resumes. The staleness check ran against its old read, so it proceeds to
   `stealStaleLock` - and the rename is **by path**: it moves whatever sits at
   the lock path now, which is p3's *live* record.
4. The vacated slot is empty. Another process (a fresh `takeDataDirLock`, or
   drizzle-kit taking the same lock) wins the exclusive create and opens
   PGlite while p3 still holds it. Two live holders.
5. p2's token verification then catches the bungle and tries to restore via
   `link` - but the slot is taken, so the restore gives up. The damage is done.

**Reachability is honest but narrow.** The window spans p2's readHolder-to-
rename gap (one `await` boundary — unbounded under descheduling, and this
codebase has measured 18-33s stalls under load) plus p2's rename-to-restore
window (a few `await`s). It needs three contenders plus a stale lock, which is
precisely the situation `drizzle-kit` against a busy dev dir creates. **The fix
direction is proven by the third config** (`Mode = "fixed"` — staleness checked
against the *current* path content atomically with the rename, the semantics
`renameat2(RENAME_EXCHANGE)` gives on Linux or `flock` gives everywhere). The
repo took the flock direction: `lockfile.ts` now holds an exclusive flock
across the whole section, and there is no steal protocol at all — the kernel
releases a dead process's lock and answers liveness authoritatively.

## everystate quirks for future spec authors

Learned the hard way, worth knowing before writing the next spec:

- No prefix minus: `NoneBase == -1` fails with "Unknown operator: `-.'"; write
  `0 - 1`.
- No `WF_vars(A)` / `SF_vars(A)` syntax, and no action parameters in temporal
  operator definitions - spell fairness inline per action:
  `[]<>( <<A>>_vars ) \/ <>[]( ~ENABLED <<A>>_vars )`. Watch the `<>`: writing
  `[]<<A>>_vars` ("always") instead of `[]<>( <<A>>_vars )` ("infinitely
  often") parses but fails at semantic-analysis time with "an action appears
  outside of a []<> or <>[] context" — and only when a PROPERTY is present,
  which makes it expensive to bisect.
- Fairness per instance (one conjunct per child/session pair) blows up the
  temporal DNF ("The temporal formula is too large to check"). Fairness on a
  quantified action shorthand (`AnyTerminate == ∃ s,c : Terminate(s,c)`) walks
  every instance eventually because each firing shrinks the enabled set — keep
  the conjunct count ≤ ~8 (ReleaseTrain has 8 and checks).
- Do not fair the ToggleNoise (ReleaseTrain precedent); the toggle lives in
  `Next` only.
- The cfg's `SPECIFICATION` line references a named spec operator — inline
  formulas are not cfg grammar.
- A `PROPERTY` of the form `A => <>B` is evaluated with the antecedent at the
  initial state only - vacuously true unless A holds at init. Wrap it: `[](A
  => <>B)`, and parenthesize the `<>` inside `=>` (`=> ( <> ( ... ) )`) — a
  precedence conflict is another parse trap.
- Liveness counterexamples must be real cycles: a pure stuttering loop is not
  reported. Give the environment an always-enabled toggle (see `ToggleNoise`)
  so "the repo stays quiet" is a cycle, not a stutter.
- Action parameters in EXCEPT (`[f EXCEPT ![x] \in S]`) are not supported —
  lift the nondeterministic choice into an `\E` at the action level.
- Every branch of every action must fully specify all primed variables; TLC
  fails the run otherwise ("not completely specified").
- State sets must be homogeneous: represent file states as tagged records
  (`[kind |-> ...]`), never strings-and-records unions, and keep sentinels in
  the numeric domain (`NoPort == 0`, not `"none"` — `{1,2,3} ∪ {"none"}` fails
  TypeOK evaluation with "compared the integer 1 with the string 'none'").
- Guard order matters for function application: `c ∈ kids[own[c]]` evaluates
  the index before the domain guard — write `own[c] \in Sessions /\ c \in
  kids[own[c]]`.
- Two live processes must never share a pid (the OS guarantees it) - model
  pid reuse as restart-picks-a-dead-pid, or the checker "finds" impossible
  races (it did, and cost a model iteration).
- TLA+ filenames must equal the module name — PascalCase `.tla` files
  (`DevSession.tla`), not kebab-case; the directory stays kebab-case.

## Scope notes

Modeled away, deliberately: boot ids and torn lock files in the lock spec
(refusal dead ends); the plugin tail of the port block (rides in the same
block); prerelease/pre.json semantics in the train spec (versioning detail,
not a shipping-safety one); the in-process double-open policy of the lock
(same-process registry, separate mechanism); bounded read-to-rename gaps (the
model assumes unbounded await delays - the conservative direction); real time
in the dev-session spec (the 5s grace / 250ms polls / 200ms watchdog poll are
nondeterministic steps under weak fairness); pid reuse; restart backoff
durations; production strictBoot; the adopt loop's dist sampling; the registry
write lock (Registry.tla's subject).

If a new protocol needs checking, follow this directory's pattern: one module
per subsystem, a `.cfg` per design variant, the source-of-truth and every
abstraction documented in the module header, the mapping table per ADR 0067,
and a row in the [guarantee ledger](../docs/agents/guarantees.md).
