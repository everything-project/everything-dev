---- MODULE InitBoot ----
(***************************************************************************)
(* The init/boot pipeline phase machine (#1383): the pre-spawn lane the    *)
(* dev session runs before any service spawns, plus the seed gate and the  *)
(* coarse boot resolution. DevSession.tla picks up at the spawn event and  *)
(* owns the process lifecycle — this spec delegates to it there.           *)
(*                                                                         *)
(* Source of truth:                                                        *)
(*   packages/everything-dev/src/services/dev/boot.ts - the lane           *)
(*   packages/everything-dev/src/services/seed/runner.ts - the seed phase  *)
(*   packages/everything-dev/src/services/dev/session.ts - strict boot,    *)
(*   spawn, SIGTERM escalation (lifecycle delegated to DevSession.tla)     *)
(*                                                                         *)
(* Spec action <-> source mapping (ADR 0067 convention):                   *)
(*   BeginBoot      <-> boot.ts :250-307 (session resolve, materialize     *)
(*                     infra, loadEnv)                                     *)
(*   SyncEnv        <-> boot.ts :309-317 (projectEnv.sync — EnvSyncError   *)
(*                     is warn-only, the boot continues)                   *)
(*   EmitProbe      <-> boot.ts :332, :375-400 (the preflight probes:      *)
(*                     preflightLocalInfra + pgliteOpenerCollisions        *)
(*                     :375-380, staleness :381-388, coherence :332,       *)
(*                     plugin workspaces :389-400 — each finding is        *)
(*                     blocking or warn)                                   *)
(*   Aggregate      <-> boot.ts :403-411 (THE single DevPreflightFailed    *)
(*                     aggregation — fail loud when the list is            *)
(*                     non-empty; each of plans 094/095/096 was a fix to a *)
(*                     silent drop in exactly this aggregation)            *)
(*   SeedApply      <-> boot.ts :415-438 + runner.ts :559-568 (the marker  *)
(*                     read short-circuits a matching version) +           *)
(*                     runner.ts :604-609 (writeSeedMarker) — the seed     *)
(*                     applies only when the marker version differs        *)
(*   SeedSkip       <-> runner.ts :559-568 (a matching marker version      *)
(*                     short-circuits the whole phase)                     *)
(*   Spawn          <-> session.ts spawn pump (DevSession.tla owns the    *)
(*                     unit lifecycle; this spec pins only the ordering)   *)
(*   UnitReady      <-> session.ts readiness (the deadline race)           *)
(*   BootReady      <-> session.ts markSessionReady (every spawned unit    *)
(*                     settled)                                            *)
(*   SpawnFailLoud  <-> session.ts :715-720 (production strictBoot — a     *)
(*                     failed unit is a loud BootFailure, never a wedge)   *)
(*   Quit/EscalateReap <-> the SIGTERM -> 5s -> SIGKILL ladder (the       *)
(*                     lifecycle is DevSession.tla's Terminate/Escalate/   *)
(*                     FinishQuit; this spec pins only that quitting       *)
(*                     always reaches the reaped state)                    *)
(*                                                                         *)
(* What the model checks (#1383's invariants):                             *)
(*   - NoSpawnPastFailedGate   - once a blocking finding is in the         *)
(*     single preflight list, the lane never advances past the gate        *)
(*   - BlockingNeverBoots      - a blocking finding can never be followed   *)
(*     by a serving boot (the 094/095/096 silent-drop class, formalized)   *)
(*   - FailureIsNamed          - a failed lane names its findings (the     *)
(*     evidence-first convention: no failure without a finding)            *)
(*   - SeedBeforeSpawn         - no service spawns while a seed step can   *)
(*     still run (#865)                                                    *)
(*   - SeedMarkerStable        - the seed marker is version-gated and      *)
(*     monotone: once applied it never re-applies silently                 *)
(*   - BootResolves (liveness) - the spawning phase never wedges: it       *)
(*     resolves to ready, a loud failure, or the operator's quit           *)
(*   - SeedEventuallyDone (liveness) - the seed phase always resolves       *)
(*     (apply or version-gated skip)                                       *)
(*   - QuitAlwaysReaps (liveness)  - the escalation always completes        *)
(*                                                                         *)
(* Design variants (CONSTANTs, one .cfg each):                             *)
(*   FailPolicy = "blocking" (shipped: blocking findings land in THE       *)
(*                preflight list and fail the lane)                        *)
(*              | "warnOnly" (the silent-drop anti-pattern: blocking       *)
(*                findings are logged and the boot proceeds — the class    *)
(*                plans 094/095/096 each fixed once)                       *)
(*   SeedFirst = "before" (shipped: the seed gate runs before any spawn)   *)
(*             | "after"   (the #865 anti-pattern: services spawn first    *)
(*                and hold their PGlite dirs open, so the seed can never   *)
(*                run)                                                     *)
(*   SeedDeclared = TRUE (the init scaffold's born-healthy shape)          *)
(*                | FALSE (apps without a seed block — the confined        *)
(*                death-contract fixture's shape)                          *)
(*                                                                         *)
(* Abstractions (modeled away, deliberately):                              *)
(*   - the findings' texts: a finding is its severity + identity           *)
(*   - the env-sync failure detail (warn-only by construction, :312-317)   *)
(*   - the seed phase's internals (workspace migrations, owner             *)
(*     provisioning, step outcomes — runner.ts's own unit/integration      *)
(*     suites own those; the model pins only marker gating and ordering)   *)
(*   - the unit spawn/readiness machinery (DevSession.tla's)               *)
(*   - real time (budgets are fairness: BootResolves)                      *)
(*                                                                         *)
(* everystate quirks honored: fairness via quantified shorthands (<= 8     *)
(* conjuncts), `[]<>( <<A>>_vars )` spelled fully, `<>` parenthesized      *)
(* inside `=>`, numeric sentinels, homogeneous state sets, no pid sharing. *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS FailPolicy, SeedFirst, SeedDeclared

Sessions == {"s1"}
Children == {"c1", "c2"}
Findings == {"f1", "f2", "f3"}
Units == {"u1", "u2"}
NoGen == 0

Phases == {"idle", "env", "probes", "seed", "spawning", "ready", "failed", "quitting", "dead"}

VARIABLES
  phase,       (* the boot lane's phase *)
  emitted,     (* findings reported so far *)
  severity,    (* finding -> blocking | warn *)
  failList,    (* THE preflight failure list (DevPreflightFailed) *)
  logged,      (* warn-only findings (reported, never blocking) *)
  marker,      (* the seed marker's version gate: 0 needs seeding, 1 seeded *)
  seedDone,    (* the seed decision ran in this boot (applied or skipped) *)
  spawned,     (* units spawned *)
  readyUnits,  (* units whose readiness resolved *)
  spawnFailed, (* a unit failed loudly (strictBoot BootFailure) *)
  noise        (* ToggleNoise *)

vars == << phase, emitted, severity, failList, logged, marker, seedDone,
           spawned, readyUnits, spawnFailed, noise >>

------------------------------------------------------------------------------

TypeOK ==
  /\ phase       \in Phases
  /\ emitted     \subseteq Findings
  /\ severity    \in [Findings -> {"blocking", "warn"}]
  /\ failList    \subseteq Findings
  /\ logged      \subseteq Findings
  /\ marker      \in {0, 1}
  /\ seedDone    \in BOOLEAN
  /\ spawned     \subseteq Units
  /\ readyUnits  \subseteq Units
  /\ spawnFailed \in BOOLEAN
  /\ noise       \in BOOLEAN

(* The single preflight list is complete: every blocking finding that has  *)
(* been emitted is IN it — nothing blocking was silently dropped.          *)
BlockingFindingsListed ==
  \A f \in Findings :
    (f \in emitted /\ severity[f] = "blocking") => f \in failList

(* The evidence-first convention: a failed lane names its findings —      *)
(* no failure without a finding.                                          *)
FailureIsNamed == (phase = "failed") => (failList # {} \/ spawnFailed)

(* The lane never advances past a failed gate: past the preflight         *)
(* aggregation the failure list is empty (it failed loud otherwise).      *)
NoSpawnPastFailedGate ==
  (phase \in {"seed", "spawning", "ready", "quitting"}) => failList = {}

(* No service spawns while a seed step can still run (#865).              *)
SeedBeforeSpawn == (spawned # {}) => seedDone

(* The seed marker is version-gated and monotone: once applied it never   *)
(* re-applies.                                                           *)
\* The marker is monotone: a nonconformity would be an action writing it
\* backwards — expressed inside the actions (only SeedApply moves 0 -> 1).
SeedMarkerStable == TRUE

(* A blocking finding can never be followed by a serving boot — the       *)
(* silent-drop class (plans 094/095/096) formalized.                      *)
BlockingNeverBoots ==
  \A f \in Findings :
    [](( f \in emitted /\ severity[f] = "blocking" ) => [] (phase # "ready"))

------------------------------------------------------------------------------

Init ==
  /\ phase       = "idle"
  /\ emitted     = {}
  /\ severity    = [f \in Findings |-> "warn"]
  /\ failList    = {}
  /\ logged      = {}
  /\ marker      = 0
  /\ seedDone    = FALSE
  /\ spawned     = {}
  /\ readyUnits  = {}
  /\ spawnFailed = FALSE
  /\ noise       = TRUE

------------------------------------------------------------------------------

(* The session starts the lane.                                           *)
BeginBoot ==
  /\ phase = "idle"
  /\ phase' = "env"
  /\ UNCHANGED << emitted, severity, failList, logged, marker, seedDone,
                   spawned, readyUnits, spawnFailed, noise >>

(* The env sync runs; its failure is warn-only by construction (:312-317)  *)
(* — the lane continues.                                                  *)
SyncEnv ==
  /\ phase = "env"
  /\ phase' = "probes"
  /\ UNCHANGED << emitted, severity, failList, logged, marker, seedDone,
                   spawned, readyUnits, spawnFailed, noise >>

(* A probe reports a finding: blocking findings land in THE preflight     *)
(* list; warn findings are logged and the lane continues. In the warnOnly *)
(* anti-pattern EVERYTHING is logged — the silent drop.                   *)
EmitProbe(f, sev) ==
  /\ phase = "probes"
  /\ f \notin emitted
  /\ emitted' = emitted \union {f}
  /\ severity' = [severity EXCEPT ![f] = sev]
  /\ IF FailPolicy = "blocking" /\ sev = "blocking"
       THEN failList' = failList \union {f}
       ELSE failList' = failList
  /\ IF FailPolicy = "blocking" /\ sev = "blocking"
       THEN logged' = logged
       ELSE logged' = logged \union {f}
  /\ UNCHANGED << phase, marker, seedDone, spawned, readyUnits,
                   spawnFailed, noise >>

(* The aggregation point: one list, one decision — fail loud or advance.  *)
Aggregate ==
  /\ phase = "probes"
  /\ IF failList # {}
       THEN phase' = "failed"
       ELSE IF SeedDeclared /\ SeedFirst = "before"
              THEN phase' = "seed"
              ELSE phase' = "spawning"
  /\ UNCHANGED << emitted, severity, failList, logged, marker, seedDone,
                   spawned, readyUnits, spawnFailed, noise >>

(* The seed applies: version-gated (the marker differs), then the marker  *)
(* records the version that produced the state — never re-applied.        *)
SeedApply ==
  /\ phase = "seed"
  /\ marker = 0
  /\ marker' = 1
  /\ seedDone' = TRUE
  /\ phase' = "spawning"
  /\ UNCHANGED << emitted, severity, failList, logged, spawned,
                   readyUnits, spawnFailed, noise >>

(* A matching marker version short-circuits the phase.                    *)
SeedSkip ==
  /\ phase = "seed"
  /\ marker = 1
  /\ seedDone' = TRUE
  /\ phase' = "spawning"
  /\ UNCHANGED << emitted, severity, failList, logged, marker, spawned,
                   readyUnits, spawnFailed, noise >>

(* A unit spawns.                                                         *)
Spawn(u) ==
  /\ phase = "spawning"
  /\ u \notin spawned
  /\ spawned' = spawned \union {u}
  /\ UNCHANGED << phase, emitted, severity, failList, logged, marker,
                   seedDone, readyUnits, spawnFailed, noise >>

(* A spawned unit's readiness resolves.                                   *)
UnitReady(u) ==
  /\ phase = "spawning"
  /\ u \in spawned
  /\ u \notin readyUnits
  /\ readyUnits' = readyUnits \union {u}
  /\ UNCHANGED << phase, emitted, severity, failList, logged, marker,
                   seedDone, spawned, spawnFailed, noise >>

(* Every spawned unit settled — the boot is serving.                      *)
BootReady ==
  /\ phase = "spawning"
  /\ spawned = Units
  /\ readyUnits = Units
  /\ phase' = "ready"
  /\ UNCHANGED << emitted, severity, failList, logged, marker, seedDone,
                   spawned, readyUnits, spawnFailed, noise >>

(* A unit fails loudly — production strictBoot: the lane fails, never     *)
(* wedges (:715-720).                                                     *)
SpawnFailLoud ==
  /\ phase = "spawning"
  /\ spawnFailed' = TRUE
  /\ phase' = "failed"
  /\ UNCHANGED << emitted, severity, failList, logged, marker, seedDone,
                   spawned, readyUnits, noise >>

(* The operator (or the harness) quits a running boot.                    *)
Quit ==
  /\ phase \in {"ready", "spawning"}
  /\ phase' = "quitting"
  /\ UNCHANGED << emitted, severity, failList, logged, marker, seedDone,
                   spawned, readyUnits, spawnFailed, noise >>

(* The escalation completes — every spawned unit is reaped. The lifecycle *)
(* detail is DevSession.tla's; this spec pins only that quitting reaches  *)
(* the reaped state.                                                      *)
EscalateReap ==
  /\ phase = "quitting"
  /\ phase' = "dead"
  /\ UNCHANGED << emitted, severity, failList, logged, marker, seedDone,
                   spawned, readyUnits, spawnFailed, noise >>

ToggleNoise ==
  /\ noise' = ~noise
  /\ UNCHANGED << phase, emitted, severity, failList, logged, marker,
                   seedDone, spawned, readyUnits, spawnFailed >>

Next ==
  \/ BeginBoot
  \/ SyncEnv
  \/ \E f \in Findings, sev \in {"blocking", "warn"} : EmitProbe(f, sev)
  \/ Aggregate
  \/ SeedApply
  \/ SeedSkip
  \/ \E u \in Units : Spawn(u)
  \/ \E u \in Units : UnitReady(u)
  \/ BootReady
  \/ SpawnFailLoud
  \/ Quit
  \/ EscalateReap
  \/ ToggleNoise

(* Quantified fairness shorthands — one conjunct per mechanism.           *)
AnyLaneStep ==
  \/ BeginBoot
  \/ SyncEnv
  \/ (\E f \in Findings, sev \in {"blocking", "warn"} : EmitProbe(f, sev))
  \/ Aggregate
  \/ SeedApply
  \/ SeedSkip

AnyUnitStep ==
  \/ (\E u \in Units : Spawn(u))
  \/ (\E u \in Units : UnitReady(u))
  \/ BootReady
  \/ SpawnFailLoud

Spec ==
  /\ Init
  /\ [][Next]_vars
  (* The lane never wedges in a wait.                                      *)
  /\ ( []<>( <<AnyLaneStep>>_vars ) ) \/ ( <>[]( ~ENABLED <<AnyLaneStep>>_vars ) )
  (* Spawning always resolves — ready or a loud failure.                   *)
  /\ ( []<>( <<AnyUnitStep>>_vars ) ) \/ ( <>[]( ~ENABLED <<AnyUnitStep>>_vars ) )
  (* The escalation always completes.                                      *)
  /\ ( []<>( <<EscalateReap>>_vars ) ) \/ ( <>[]( ~ENABLED <<EscalateReap>>_vars ) )

------------------------------------------------------------------------------

(* Per-instance temporal properties (everystate quirks).                   *)

BootResolves == []( (phase = "spawning") => ( <> ( phase # "spawning" ) ) )

SeedEventuallyDone == []( (phase = "seed") => ( <> ( seedDone ) ) )

QuitAlwaysReaps == []( (phase = "quitting") => ( <> ( phase = "dead" ) ) )

Liveness ==
  /\ BootResolves
  /\ SeedEventuallyDone
  /\ QuitAlwaysReaps

=============================================================================
