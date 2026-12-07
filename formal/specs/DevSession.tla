---- MODULE DevSession ----
(***************************************************************************)
(* The bos dev session lifecycle: processes, the pid registry, orphans,    *)
(* and kill. (#1370)                                                       *)
(*                                                                         *)
(* Source of truth:                                                        *)
(*   packages/everything-dev/src/services/dev/session.ts - the session     *)
(*   packages/everything-dev/src/services/processes/kill.ts - escalation   *)
(*   packages/everything-dev/src/services/processes/registry.ts - registry *)
(*                                                                         *)
(* Spec action <-> source mapping (ADR 0067 convention):                   *)
(*   Begin          <-> session.ts :174-233 (boot + registerStandalone)     *)
(*   Spawn          <-> session.ts :646-666 (startUnit + syncChildPids;     *)
(*                      registry.ts :246-254 updateChildPids)              *)
(*   Crash          <-> session.ts :543-548 (process exit events)          *)
(*   Restart        <-> session.ts :550-575 (dev restart; MAX_UNIT_        *)
(*                      RESTARTS = 3 at :524; backoff elided)              *)
(*   MarkReady      <-> session.ts :722-746 (registry.ts :256-264          *)
(*                      markSessionReady)                                  *)
(*   Quit           <-> session.ts :324-338 (shutdown -> deferred; second  *)
(*                      graceful = force, :329-333)                        *)
(*   Terminate      <-> session.ts :348-352 (finalizer terminate loop) +   *)
(*                      kill.ts :39-48 (groupKill SIGTERM)                 *)
(*   Escalate       <-> kill.ts :50-54 (grace lapses -> group SIGKILL)     *)
(*   DieGracefully  <-> kill.ts :24-34 (waitGone observes the exit)        *)
(*   WatchdogReap   <-> session.ts :424-436 (child ppid poll -> force      *)
(*                      exit when the parent dies)                         *)
(*   AdoptOrphans   <-> session.ts :111-137 (adoptOrphanedChildren: reap   *)
(*                      the recorded children of dead sessions, prune)     *)
(*   FinishQuit     <-> session.ts :356-376 (port-bind probe +             *)
(*                      unregisterPid)                                     *)
(*   SessionCrash   <-> the abrupt-death premise: no unregister, no kills  *)
(*                      - the stale entry survives until adoption prunes   *)
(*                                                                         *)
(* What the model checks against #1370's invariants:                       *)
(*   - NoTwoLiveSessionsClaimPort - two live sessions never share a port   *)
(*     (allocation itself is PortBlocks.tla's; this pins the lifecycle     *)
(*     around a claim: held while alive, released at death)                *)
(*   - NonEmptyChildPidsMeansReady - the awaitRegistryEntry contract       *)
(*     (tests/regression/framework/stack.go:262): a non-empty childPids    *)
(*     map means the session finished booting. #1275 hazard 2.             *)
(*   - OrphanReaped (liveness) - a child whose session died is eventually  *)
(*     dead. Two reaping paths exist: the child's own ppid watchdog        *)
(*     (the backstop, session.ts :424-436) and a later session boot's      *)
(*     adoption (best-effort, deliberately UNFAIR - a new boot may never   *)
(*     come, the way ReleaseTrain.tla leaves redispatch to a human).       *)
(*     #1275 hazard 1: a detached, watchdog-less watcher has no path to    *)
(*     death at all - the leak.                                            *)
(*   - QuitCompletes (liveness) - a quitting session always finishes its   *)
(*     teardown: it kills every process it can reach and unregisters.      *)
(*   - TypeOK                                                              *)
(*                                                                         *)
(* Kill idempotency is structural, not a modeled action: kill.ts :15-21    *)
(* swallows ESRCH twice (group-kill failure falls back to the direct pid,  *)
(* whose failure is also swallowed) - killing a dead target is a no-op.    *)
(*                                                                         *)
(* Abstractions (modeled away, deliberately):                              *)
(*   - real time: the 5s grace, 250ms kill polls, 200ms watchdog poll are  *)
(*     nondeterministic steps; weak fairness stands in for the timers      *)
(*   - pid reuse: children draw fresh identities from a bounded pool       *)
(*   - restart backoff durations: a restart is a fresh spawn that spends   *)
(*     the session's bounded restart budget                                *)
(*   - production strictBoot (BootFailure at session.ts :715-720): dev     *)
(*     semantics only - the production path exits the session, it does     *)
(*     not change the kill or orphan machinery                             *)
(*   - the adopt loop's dist sampling (#942): a replace is just a restart  *)
(*   - the registry write lock (registry.ts :185-218) is Registry.tla's    *)
(*     subject; every write here is one atomic step (tmp+rename, :141-147) *)
(*                                                                         *)
(* Design variants (CONSTANTs, one .cfg each):                             *)
(*   RecordMode = "incremental" (shipped: syncChildPids after every spawn) *)
(*              | "readygated"  (the documented contract: the complete     *)
(*                map is written once, at markSessionReady)                *)
(*   DetachWatchers = FALSE (shipped claim: every spawned process joins    *)
(*                    the session's process group and runs the watchdog)   *)
(*                  | TRUE  (the #1275 leak shape: a watcher spawned       *)
(*                    detached, outside the group, with no watchdog)       *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Units, MaxRestarts, RecordMode, DetachWatchers

Sessions == {"s1", "s2"}
Children == {"c1", "c2", "c3", "c4"}
None == "none"
NoPort == 0

Alive(s) == sess[s] \in {"booting", "ready", "quitting"}

(* A child the machinery can reach: in the owner's process group, so the   *)
(* group-targeted kill (kill.ts :14) reaches it.                           *)
Reachable(c) == grp[c]

OwnedAlive(c) ==
  /\ own[c] \in Sessions
  /\ cst[c] \in {"running", "termed"}

Orphan(c) ==
  /\ own[c] \in Sessions
  /\ sess[own[c]] = "dead"
  /\ cst[c] \in {"running", "termed"}

VARIABLES
  sess,      (* session phase *)
  own,       (* child -> owning session, or None *)
  cst,       (* child -> {"unspawned", "running", "termed", "dead"} *)
  grp,       (* child -> joins the owner's process group *)
  wdg,       (* child -> runs the ppid watchdog *)
  stub,      (* child -> ignores SIGTERM (exercises the escalation) *)
  kids,      (* registry childPids per session *)
  rdy,       (* registry ready flag per session *)
  port,      (* claimed port per session *)
  spawned,   (* boot units spawned per session *)
  restarts,  (* restart budget spent per session *)
  noise      (* ToggleNoise: the always-enabled environment toggle *)

vars == << sess, own, cst, grp, wdg, stub, kids, rdy, port, spawned, restarts, noise >>

------------------------------------------------------------------------------

TypeOK ==
  /\ sess     \in [Sessions -> {"idle", "booting", "ready", "quitting", "dead"}]
  /\ own      \in [Children -> Sessions \union {None}]
  /\ cst      \in [Children -> {"unspawned", "running", "termed", "dead"}]
  /\ grp      \in [Children -> BOOLEAN]
  /\ wdg      \in [Children -> BOOLEAN]
  /\ stub     \in [Children -> BOOLEAN]
  /\ kids     \in [Sessions -> SUBSET Children]
  /\ rdy      \in [Sessions -> BOOLEAN]
  /\ port     \in [Sessions -> {0, 1, 2, 3}]
  /\ spawned  \in [Sessions -> 0..Units]
  /\ restarts \in [Sessions -> 0..MaxRestarts]
  /\ noise    \in BOOLEAN

(* A recorded child was actually spawned by its owner and is not yet       *)
(* known-dead to the session - the registry snapshot honesty floor.        *)
RegistryHonest ==
  \A c \in Children :
    (own[c] \in Sessions /\ c \in kids[own[c]]) =>
      cst[c] \in {"running", "termed", "dead"}

NoTwoLiveSessionsClaimPort ==
  \A s \in Sessions, t \in Sessions :
    (s # t /\ Alive(s) /\ Alive(t)) => port[s] # port[t]

(* The awaitRegistryEntry contract (stack.go:262): a session whose        *)
(* childPids map is non-empty has finished booting.                        *)
NonEmptyChildPidsMeansReady ==
  \A s \in Sessions : kids[s] # {} => rdy[s]

------------------------------------------------------------------------------

Init ==
  /\ sess     = [s \in Sessions |-> "idle"]
  /\ own      = [c \in Children |-> None]
  /\ cst      = [c \in Children |-> "unspawned"]
  /\ grp      = [c \in Children |-> TRUE]
  /\ wdg      = [c \in Children |-> TRUE]
  /\ stub     = [c \in Children |-> FALSE]
  /\ kids     = [s \in Sessions |-> {}]
  /\ rdy      = [s \in Sessions |-> FALSE]
  /\ port     = [s \in Sessions |-> NoPort]
  /\ spawned  = [s \in Sessions |-> 0]
  /\ restarts = [s \in Sessions |-> 0]
  /\ noise    = TRUE

------------------------------------------------------------------------------

(* A session boots: registers itself (empty childPids, not ready) and      *)
(* claims a port no other live session holds. Each session lives once.     *)
Begin(s) ==
  /\ sess[s] = "idle"
  /\ \E p \in {1, 2, 3} :
       /\ \A t \in Sessions : (t # s /\ Alive(t)) => port[t] # p
       /\ port' = [port EXCEPT ![s] = p]
       /\ sess'   = [sess EXCEPT ![s] = "booting"]
       /\ kids'   = [kids EXCEPT ![s] = {}]
       /\ rdy'    = [rdy EXCEPT ![s] = FALSE]
       /\ spawned'   = [spawned EXCEPT ![s] = 0]
       /\ restarts'  = [restarts EXCEPT ![s] = 0]
       /\ UNCHANGED << own, cst, grp, wdg, stub, noise >>

(* One process spawn: the child joins the group and runs the watchdog      *)
(* unless it is a watcher and the variant detaches watchers (the #1275     *)
(* shape). In the shipped RecordMode the spawn also records the child in   *)
(* the registry atomically (syncChildPids + updateChildPids under the      *)
(* lock); "readygated" defers the whole map to MarkReady.                  *)
Spawn(s, c) ==
  /\ sess[s] \in {"booting", "ready"}
  /\ spawned[s] < Units
  /\ cst[c] = "unspawned"
  /\ own[c] = None
  /\ \E kind \in {"service", "watcher"} :
       /\ \E st \in BOOLEAN :
            /\ grp' = [grp EXCEPT ![c] = ~(DetachWatchers /\ kind = "watcher")]
            /\ wdg' = [wdg EXCEPT ![c] = ~(DetachWatchers /\ kind = "watcher")]
            /\ stub' = [stub EXCEPT ![c] = st]
            /\ own' = [own EXCEPT ![c] = s]
            /\ cst' = [cst EXCEPT ![c] = "running"]
            /\ IF RecordMode = "incremental"
                 THEN kids' = [kids EXCEPT ![s] = kids[s] \union {c}]
                 ELSE UNCHANGED kids
            /\ spawned' = [spawned EXCEPT ![s] = spawned[s] + 1]
            /\ UNCHANGED << sess, rdy, port, restarts, noise >>

(* A child exits on its own. Before the session is ready this is a start   *)
(* failure (dev tolerates; no restart - session.ts :543-548); after ready  *)
(* the dev restart schedule applies (bounded, :557-575).                   *)
Crash(c) ==
  /\ cst[c] = "running"
  /\ cst' = [cst EXCEPT ![c] = "dead"]
  /\ UNCHANGED << sess, own, grp, wdg, stub, kids, rdy, port, spawned, restarts, noise >>

Restart(s) ==
  /\ sess[s] = "ready"
  /\ restarts[s] < MaxRestarts
  /\ \E c \in Children, d \in Children :
       /\ own[c] = s
       /\ cst[c] = "dead"
       /\ cst[d] = "unspawned"
       /\ own[d] = None
       /\ \E st \in BOOLEAN :
            /\ restarts' = [restarts EXCEPT ![s] = restarts[s] + 1]
            /\ grp' = [grp EXCEPT ![d] = TRUE]
            /\ wdg' = [wdg EXCEPT ![d] = TRUE]
            /\ stub' = [stub EXCEPT ![d] = st]
            /\ own' = [own EXCEPT ![d] = s]
            /\ cst' = [cst EXCEPT ![d] = "running"]
            /\ IF RecordMode = "incremental"
                 THEN kids' = [kids EXCEPT ![s] = kids[s] \union {d}]
                 ELSE UNCHANGED kids
            /\ UNCHANGED << sess, rdy, port, spawned, noise >>

(* Startup completes: markSessionReady. "readygated" writes the complete   *)
(* map of live owned children here - the contract's single atomic write.   *)
MarkReady(s) ==
  /\ sess[s] = "booting"
  /\ spawned[s] = Units
  /\ sess' = [sess EXCEPT ![s] = "ready"]
  /\ rdy' = [rdy EXCEPT ![s] = TRUE]
  /\ IF RecordMode = "readygated"
       THEN kids' = [kids EXCEPT
                       ![s] = {c \in Children : own[c] = s /\ cst[c] \in {"running", "termed"}}]
       ELSE UNCHANGED kids
  /\ UNCHANGED << own, cst, grp, wdg, stub, port, spawned, restarts, noise >>

(* A graceful quit (user ^C, bos kill, second ^C -> force): the session    *)
(* stops taking new work and the teardown finalizer runs.                  *)
Quit(s) ==
  /\ sess[s] \in {"booting", "ready"}
  /\ sess' = [sess EXCEPT ![s] = "quitting"]
  /\ UNCHANGED << own, cst, grp, wdg, stub, kids, rdy, port, spawned, restarts, noise >>

(* The teardown's terminate: SIGTERM to the child's process group - it     *)
(* reaches every in-group member; a detached process is untouched.         *)
Terminate(s, c) ==
  /\ sess[s] = "quitting"
  /\ own[c] = s
  /\ cst[c] = "running"
  /\ Reachable(c)
  /\ cst' = [cst EXCEPT ![c] = "termed"]
  /\ UNCHANGED << sess, own, grp, wdg, stub, kids, rdy, port, spawned, restarts, noise >>

(* The child honored SIGTERM.                                              *)
DieGracefully(c) ==
  /\ cst[c] = "termed"
  /\ ~stub[c]
  /\ cst' = [cst EXCEPT ![c] = "dead"]
  /\ UNCHANGED << sess, own, grp, wdg, stub, kids, rdy, port, spawned, restarts, noise >>

(* The grace lapsed (kill.ts :50-54): group SIGKILL - reaches every        *)
(* in-group member regardless of stubbornness.                             *)
Escalate(c) ==
  /\ cst[c] = "termed"
  /\ Reachable(c)
  /\ cst' = [cst EXCEPT ![c] = "dead"]
  /\ UNCHANGED << sess, own, grp, wdg, stub, kids, rdy, port, spawned, restarts, noise >>

(* The child's ppid watchdog (session.ts :424-436): the parent died, the   *)
(* child force-exits. The orphan backstop.                                 *)
WatchdogReap(c) ==
  /\ Orphan(c)
  /\ wdg[c]
  /\ cst' = [cst EXCEPT ![c] = "dead"]
  /\ UNCHANGED << sess, own, grp, wdg, stub, kids, rdy, port, spawned, restarts, noise >>

(* A booting or live session adopts the orphans of a dead one: reap the    *)
(* recorded, in-group, still-alive children and prune the dead entry       *)
(* (session.ts :111-137). Best-effort recovery - deliberately unfair.      *)
AdoptOrphans(s, t) ==
  /\ s # t
  /\ Alive(s)
  /\ sess[t] = "dead"
  /\ kids[t] # {}
  /\ \E c \in Children :
       /\ own[c] = t
       /\ cst[c] \in {"running", "termed"}
       /\ Reachable(c)
       /\ cst' = [cst EXCEPT ![c] = "dead"]
       /\ kids' = [kids EXCEPT ![t] = {}]
       /\ UNCHANGED << sess, own, grp, wdg, stub, rdy, port, spawned, restarts, noise >>

(* The session's own teardown finished: every process it can reach is      *)
(* dead (detached leaks do not block the exit - the session leaves them),  *)
(* the port is released, the entry unregistered (session.ts :356-376).     *)
FinishQuit(s) ==
  /\ sess[s] = "quitting"
  /\ \A c \in Children :
       (own[c] = s /\ Reachable(c)) => cst[c] = "dead"
  /\ sess' = [sess EXCEPT ![s] = "dead"]
  /\ port' = [port EXCEPT ![s] = NoPort]
  /\ kids' = [kids EXCEPT ![s] = {}]
  /\ UNCHANGED << own, cst, grp, wdg, stub, rdy, spawned, restarts, noise >>

(* The session process dies abruptly (kill -9, OOM, crash): no kills, no   *)
(* unregister - the stale entry survives until adoption prunes it, and     *)
(* the children are orphaned.                                              *)
SessionCrash(s) ==
  /\ Alive(s)
  /\ sess' = [sess EXCEPT ![s] = "dead"]
  /\ port' = [port EXCEPT ![s] = NoPort]
  /\ UNCHANGED << own, cst, grp, wdg, stub, kids, rdy, spawned, restarts, noise >>

ToggleNoise ==
  /\ noise' = ~noise
  /\ UNCHANGED << sess, own, cst, grp, wdg, stub, kids, rdy, port, spawned, restarts >>

Next ==
  \/ \E s \in Sessions :
       \/ Begin(s)
       \/ MarkReady(s)
       \/ Quit(s)
       \/ FinishQuit(s)
       \/ SessionCrash(s)
       \/ Restart(s)
       \/ \E c \in Children : Spawn(s, c)
       \/ \E c \in Children : Terminate(s, c)
       \/ \E t \in Sessions : AdoptOrphans(s, t)
  \/ \E c \in Children :
       \/ Crash(c)
       \/ DieGracefully(c)
       \/ Escalate(c)
       \/ WatchdogReap(c)
  \/ ToggleNoise

(* Quantified action shorthands for the fairness conjuncts - one conjunct   *)
(* per mechanism, not per instance: a firing reduces the set that keeps     *)
(* the action enabled, so weak fairness on the disjunction walks every      *)
(* instance eventually. (Keeps the temporal formula's DNF small -           *)
(* ReleaseTrain.tla does the same.)                                         *)

AnyTerminate == \E s \in Sessions, c \in Children : Terminate(s, c)

AnyEscalate == \E c \in Children : Escalate(c)

AnyWatchdog == \E c \in Children : WatchdogReap(c)

AnyFinishQuit == \E s \in Sessions : FinishQuit(s)

Spec ==
  /\ Init
  /\ [][Next]_vars
  (* Weak fairness, spelled inline (everystate quirks). Terminate: the      *)
  (* teardown finalizer reaches every reachable running child.              *)
  /\ ( []<>( <<AnyTerminate>>_vars ) ) \/ ( <>[]( ~ENABLED <<AnyTerminate>>_vars ) )
  (* Escalate: the grace timer always lapses - a TERMed reachable child     *)
  (* dies even if it ignores SIGTERM.                                       *)
  /\ ( []<>( <<AnyEscalate>>_vars ) ) \/ ( <>[]( ~ENABLED <<AnyEscalate>>_vars ) )
  (* WatchdogReap: the 200ms ppid poll always fires - the orphan backstop.  *)
  /\ ( []<>( <<AnyWatchdog>>_vars ) ) \/ ( <>[]( ~ENABLED <<AnyWatchdog>>_vars ) )
  (* FinishQuit: the teardown finalizer always completes.                   *)
  /\ ( []<>( <<AnyFinishQuit>>_vars ) ) \/ ( <>[]( ~ENABLED <<AnyFinishQuit>>_vars ) )
  (* ToggleNoise is in Next but deliberately unfared - the pilot precedent  *)
  (* (ReleaseTrain.tla); fairing it trips TLC's temporal formula handling.  *)

------------------------------------------------------------------------------

(* Per-instance temporal properties - everystate quirk: no action or       *)
(* state parameters inside temporal operator definitions.                  *)

OrphanReaped_c1 ==
  []( (own["c1"] \in Sessions /\ sess[own["c1"]] = "dead") => ( <> ( cst["c1"] = "dead" ) ) )

OrphanReaped_c2 ==
  []( (own["c2"] \in Sessions /\ sess[own["c2"]] = "dead") => ( <> ( cst["c2"] = "dead" ) ) )

OrphanReaped_c3 ==
  []( (own["c3"] \in Sessions /\ sess[own["c3"]] = "dead") => ( <> ( cst["c3"] = "dead" ) ) )

OrphanReaped_c4 ==
  []( (own["c4"] \in Sessions /\ sess[own["c4"]] = "dead") => ( <> ( cst["c4"] = "dead" ) ) )

QuitCompletes_s1 == []( (sess["s1"] = "quitting") => ( <> ( sess["s1"] = "dead" ) ) )

QuitCompletes_s2 == []( (sess["s2"] = "quitting") => ( <> ( sess["s2"] = "dead" ) ) )

(* One conjunctive property keeps the temporal DNF small (10 separate      *)
(* PROPERTY lines blew up TLC's DNF construction).                         *)
Liveness ==
  /\ OrphanReaped_c1
  /\ OrphanReaped_c2
  /\ OrphanReaped_c3
  /\ OrphanReaped_c4
  /\ QuitCompletes_s1
  /\ QuitCompletes_s2

=============================================================================
