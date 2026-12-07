---- MODULE SnapshotSwap ----
(***************************************************************************)
(* The host snapshot swap under traffic (#1371): the published pointer,    *)
(* the adopt transaction, the shadow-flip serving swap, in-flight          *)
(* requests, the coherence hold, and the reconciler.                       *)
(*                                                                         *)
(* Source of truth:                                                        *)
(*   host/src/services/runtime-snapshot.ts  - the serving state + Ref swap *)
(*   host/src/services/snapshot-coordinator.ts - the adopt transaction     *)
(*   host/src/services/snapshot-reconciler.ts - the pendingRestart consumer*)
(*   host/src/services/snapshot-watch.ts - the tick that triggers adopt    *)
(*   host/src/services/ui-compose.ts / serving-caches.ts - the caches      *)
(*                                                                         *)
(* Spec action <-> source mapping (ADR 0067 convention):                   *)
(*   Publish        <-> the registry's FastKV publish (external; the watch  *)
(*                     fetches it per tick, snapshot-watch.ts fetchPointer) *)
(*   SeePointer     <-> snapshot-watch.ts :122-165 (one watch tick: fetch, *)
(*                     digest-compare against lastSeen, start the adopt)   *)
(*   DeriveUnchanged <-> snapshot-coordinator.ts :191-197 (nextDigest =    *)
(*                     current deploymentDigest -> "unchanged"; the ledger *)
(*                     clears at :194)                                     *)
(*   DeriveFail     <-> :185-189 (resolve/derive failures leave the live   *)
(*                     snapshot untouched, lastSeen unchanged - retry)     *)
(*   ToPrewarm      <-> :208-216 (the next state is minted with its own    *)
(*                     fresh caches; composeUi pre-warms THEM)             *)
(*   PrewarmFail    <-> :214-216 (pre-warm compose failed - the abandoned   *)
(*                     partial state is discarded)                         *)
(*   ToVerify       <-> :218-227 (verifyChain over the pinned entries)     *)
(*   VerifyFail     <-> :228-233 (chain verification failed - the          *)
(*                     pre-warmed state is discarded, nothing swapped)     *)
(*   HoldAdopt      <-> :199-206 (boot-frozen pins moved + BOS_HOLD_ON_    *)
(*                     BACKEND_CHANGE: no swap; the ledger records the     *)
(*                     held remotes; the pre-warmed state is discarded;    *)
(*                     lastSeen records the digest - a held adopt counts   *)
(*                     as seen, snapshot-watch.ts :186-188)                *)
(*   SwapAdopt      <-> :235-239 + runtime-snapshot.ts :112-116 (the      *)
(*                     digest stamped, ONE atomic Ref write installs the   *)
(*                     next state, and the replaced state's `release`      *)
(*                     clears its serving caches - runtime-snapshot.ts     *)
(*                     :62-66; the pendingRestart ledger clears, :236)     *)
(*   SwapCaches     <-> the split anti-pattern: config and caches flipped  *)
(*                     in two steps (what ONE Ref write exists to prevent) *)
(*   RequestStart   <-> the SSR path's getServingState capture (program.ts *)
(*                     :67, :113; serving-swap-under-traffic.test.ts       *)
(*                     :291-299) - ONE state captured per request          *)
(*   RequestComplete<-> the request completes against its captured state   *)
(*                     (:310-313: completes fully old-snapshot)            *)
(*   ReplaceCommit  <-> snapshot-reconciler.ts :110-137 (verify passed ->  *)
(*                     persist approved snapshot -> replace instance ->    *)
(*                     clear the ledger; shipped) and the noclear          *)
(*                     anti-pattern: commit without clearing - the ledger  *)
(*                     re-arms and the instance replacement loops          *)
(*   AdoptPermit    <-> snapshot-coordinator.ts :252-268 (Semaphore(1) -   *)
(*                     two pre-warms racing would both swap; modeled by    *)
(*                     ONE transaction state machine, so no interleave)    *)
(*                                                                         *)
(* What the model checks (#1371's invariants):                             *)
(*   - CoherentServing       - the serving generation's config and caches  *)
(*     flip together (ONE atomic Ref write); a half-applied generation is  *)
(*     unreachable in the shipped design                                   *)
(*   - NoMixedCapture        - a request never captures a half-applied     *)
(*     generation (config from one, caches from another)                   *)
(*   - SingleServingPrimed   - at most the serving generation and the      *)
(*     transaction's pre-warm target have live caches; everything else is  *)
(*     released (the leak measurement, :322-324)                           *)
(*   - AdoptEventuallySettles (liveness) - the transaction never wedges:   *)
(*     every phase resolves to idle or advances                            *)
(*   - RequestsComplete (liveness)       - an in-flight request always     *)
(*     completes                                                           *)
(*   - HeldResolves (liveness)           - a held coordinator does not     *)
(*     wedge the host forever: the reconciler commits the replacement and  *)
(*     clears the ledger (weak fairness on the tick). A BROKEN publish     *)
(*     defers forever by design - the coherent old pair keeps serving,     *)
(*     which is not a wedge; only valid publishes are modeled.             *)
(*                                                                         *)
(* Design variants (CONSTANT Mode, one .cfg each):                         *)
(*   "shipped" - the atomic shadow-flip; all invariants hold               *)
(*   "split"   - config and caches flipped in two steps: CoherentServing   *)
(*               and NoMixedCapture are violated in the swap window        *)
(*               (what the single Ref write exists to prevent)             *)
(*   "noclear" - the reconciler commits but never clears the ledger:       *)
(*               HeldResolves is violated (the restart loop)               *)
(*                                                                         *)
(* Abstractions (modeled away, deliberately):                             *)
(*   - compose content: a generation is its digest; a request's response   *)
(*     is its captured generation by construction (the C7 measurement     *)
(*     test asserts the rendered body; the model asserts the capture)     *)
(*   - real time: the watch interval, adopt backoff, and tick cadence are  *)
(*     nondeterministic steps under weak fairness                          *)
(*   - the permit: one transaction state machine stands in for the         *)
(*     Semaphore(1) - concurrent adopts cannot interleave                  *)
(*   - verifyChain's internals: verify passes for valid publishes (only    *)
(*     valid publishes are modeled) and the persistApprovedSnapshot write  *)
(*     is non-fatal detail                                                 *)
(*   - the replacement's new instance booting whole: out of scope - the    *)
(*     model tracks THIS instance's serving state and the ledger           *)
(*   - restartRequired surface details (/health, /.well-known/version)     *)
(*                                                                         *)
(* everystate quirks honored: fairness via quantified shorthands (<= 8     *)
(* conjuncts), `[]<>( <<A>>_vars )` spelled fully, `<>` parenthesized      *)
(* inside `=>`, numeric sentinels, homogeneous state sets, no pid sharing. *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Mode

Gens == {1, 2, 3}
Requests == {"r1", "r2"}
NoGen == 0
Mixed == 4
AdoptPhases == {"idle", "deriving", "prewarming", "verifying"}

VARIABLES
  published,     (* the published pointer's digest *)
  lastSeen,      (* the watch fiber's last seen digest *)
  servingCfg,    (* the serving generation's config *)
  servingCaches, (* the serving generation's caches *)
  adoptPhase,    (* the adopt transaction's phase *)
  adoptTarget,   (* the digest the transaction is adopting *)
  req,           (* request -> captured generation (0 none, 4 mixed) *)
  caches,        (* generation -> none | primed | released *)
  held,          (* the pendingRestart ledger is non-empty *)
  noise          (* ToggleNoise *)

vars == << published, lastSeen, servingCfg, servingCaches, adoptPhase,
           adoptTarget, req, caches, held, noise >>

------------------------------------------------------------------------------

TypeOK ==
  /\ published     \in {0, 1, 2, 3}
  /\ lastSeen      \in {0, 1, 2, 3}
  /\ servingCfg    \in Gens
  /\ servingCaches \in Gens
  /\ adoptPhase    \in AdoptPhases
  /\ adoptTarget   \in {0, 1, 2, 3}
  /\ req           \in [Requests -> {0, 1, 2, 3, 4}]
  /\ caches        \in [Gens -> {"none", "primed", "released"}]
  /\ held          \in BOOLEAN
  /\ noise         \in BOOLEAN

(* The serving generation's config and caches are one generation - the     *)
(* atomic Ref write's contract. The split variant violates this in the     *)
(* swap window by design.                                                  *)
CoherentServing == servingCfg = servingCaches

(* No request captures a half-applied generation.                          *)
NoMixedCapture == \A r \in Requests : req[r] # Mixed

(* Live caches belong to at most the serving generation and the            *)
(* transaction's pre-warm target - repeated swaps never accumulate.        *)
SingleServingPrimed ==
  \A g \in Gens : caches[g] = "primed" => (g = servingCfg \/ g = adoptTarget)

------------------------------------------------------------------------------

Init ==
  /\ published     = 1
  /\ lastSeen      = 1
  /\ servingCfg    = 1
  /\ servingCaches = 1
  /\ adoptPhase    = "idle"
  /\ adoptTarget   = NoGen
  /\ req           = [r \in Requests |-> NoGen]
  /\ caches        = [g \in Gens |-> IF g = 1 THEN "primed" ELSE "none"]
  /\ held          = FALSE
  /\ noise         = TRUE

------------------------------------------------------------------------------

(* The registry publish moves the pointer (the env; unfair).               *)
Publish(g) ==
  /\ published' = g
  /\ UNCHANGED << lastSeen, servingCfg, servingCaches, adoptPhase, adoptTarget,
                   req, caches, held, noise >>

(* The watch tick sees a new digest and starts the transaction.            *)
SeePointer ==
  /\ adoptPhase = "idle"
  /\ published # NoGen
  /\ published # lastSeen
  /\ adoptPhase' = "deriving"
  /\ adoptTarget' = published
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, req,
                   caches, held, noise >>

(* The derive pipeline resolved to the serving digest - "unchanged"; the   *)
(* ledger clears (:194).                                                   *)
DeriveUnchanged ==
  /\ adoptPhase = "deriving"
  /\ adoptTarget = servingCfg
  /\ adoptPhase' = "idle"
  /\ adoptTarget' = NoGen
  /\ held' = FALSE
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, req,
                   caches, noise >>

(* The derive failed - the live snapshot is untouched, lastSeen unchanged  *)
(* (the next tick retries).                                                *)
DeriveFail ==
  /\ adoptPhase = "deriving"
  /\ adoptPhase' = "idle"
  /\ adoptTarget' = NoGen
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, req,
                   caches, held, noise >>

(* Derive succeeded: the next state's OWN fresh caches get pre-warmed      *)
(* (:208-216).                                                             *)
ToPrewarm ==
  /\ adoptPhase = "deriving"
  /\ adoptTarget # servingCfg
  /\ adoptPhase' = "prewarming"
  /\ caches' = [caches EXCEPT ![adoptTarget] = "primed"]
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, adoptTarget,
                   req, held, noise >>

(* The pre-warm compose failed - the abandoned partial state is discarded. *)
PrewarmFail ==
  /\ adoptPhase = "prewarming"
  /\ adoptPhase' = "idle"
  /\ adoptTarget' = NoGen
  /\ caches' = [caches EXCEPT ![adoptTarget] = "released"]
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, req,
                   held, noise >>

(* Pre-warm done: the candidate composition walks the verification chain.  *)
ToVerify ==
  /\ adoptPhase = "prewarming"
  /\ adoptPhase' = "verifying"
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, adoptTarget,
                   req, caches, held, noise >>

(* Chain verification failed - the pre-warmed state is discarded, nothing  *)
(* swapped (:228-233).                                                     *)
VerifyFail ==
  /\ adoptPhase = "verifying"
  /\ adoptPhase' = "idle"
  /\ adoptTarget' = NoGen
  /\ caches' = [caches EXCEPT ![adoptTarget] = "released"]
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, req,
                   held, noise >>

(* The pointer moved a boot-frozen pin and the hold is on: no swap, the    *)
(* pre-warmed state is discarded, the ledger records the hold, and         *)
(* lastSeen records the digest (:199-206 - a held adopt counts as seen).   *)
HoldAdopt ==
  /\ adoptPhase = "verifying"
  /\ adoptPhase' = "idle"
  /\ held' = TRUE
  /\ lastSeen' = adoptTarget
  /\ adoptTarget' = NoGen
  /\ caches' = [caches EXCEPT ![adoptTarget] = "released"]
  /\ UNCHANGED << published, servingCfg, servingCaches, req, noise >>

(* The swap. Shipped: ONE atomic step flips config AND caches and runs the *)
(* replaced state's release (:235-239, runtime-snapshot.ts :112-116).      *)
(* Split: the config flips first - the caches follow in SwapCaches, and    *)
(* the window between them is the half-applied generation.                 *)
SwapAdopt ==
  /\ adoptPhase = "verifying"
  /\ IF Mode # "split"
       THEN /\ servingCfg' = adoptTarget
            /\ servingCaches' = adoptTarget
            /\ caches' = [caches EXCEPT ![servingCfg] = "released"]
            /\ held' = FALSE
            /\ UNCHANGED << published, req, noise >>
       ELSE /\ servingCfg' = adoptTarget
            /\ UNCHANGED << servingCaches, caches, held, published, req,
                             noise >>
  /\ lastSeen' = adoptTarget
  /\ adoptPhase' = "idle"
  /\ adoptTarget' = NoGen

(* The split variant's second half: the caches flip and the replaced       *)
(* generation's release runs.                                              *)
SwapCaches ==
  /\ Mode = "split"
  /\ servingCfg # servingCaches
  /\ servingCaches' = servingCfg
  /\ caches' = [caches EXCEPT ![servingCaches] = "released"]
  /\ UNCHANGED << published, lastSeen, servingCfg, adoptPhase, adoptTarget,
                   req, held, noise >>

(* A request arrives and captures ONE serving state (the SSR path's        *)
(* getServingState). In the split window the capture is mixed.             *)
RequestStart(r) ==
  /\ req[r] = NoGen
  /\ req' = [req EXCEPT ![r] =
               IF servingCfg = servingCaches THEN servingCfg ELSE Mixed]
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, adoptPhase,
                   adoptTarget, caches, held, noise >>

(* The request completes - fully against its captured state (:310-313).    *)
RequestComplete(r) ==
  /\ req[r] # NoGen
  /\ req' = [req EXCEPT ![r] = NoGen]
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, adoptPhase,
                   adoptTarget, caches, held, noise >>

(* The reconciler tick commits the replacement and clears the ledger       *)
(* (:110-137): the replacement instance boots the published generation     *)
(* WHOLE - config and caches together - so serving converges to the        *)
(* published pointer. In the noclear anti-pattern the ledger survives the  *)
(* commit - the tick re-commits forever (the restart loop).                *)
ReplaceCommit ==
  /\ held
  /\ published # NoGen
  /\ servingCfg' = published
  /\ servingCaches' = published
  /\ caches' = [caches EXCEPT ![servingCfg] = "released"]
  /\ IF Mode = "noclear" THEN UNCHANGED held ELSE held' = FALSE
  /\ UNCHANGED << published, lastSeen, adoptPhase, adoptTarget, req, noise >>

ToggleNoise ==
  /\ noise' = ~noise
  /\ UNCHANGED << published, lastSeen, servingCfg, servingCaches, adoptPhase,
                   adoptTarget, req, caches, held >>

Next ==
  \/ \E g \in Gens : Publish(g)
  \/ SeePointer
  \/ DeriveUnchanged
  \/ DeriveFail
  \/ ToPrewarm
  \/ PrewarmFail
  \/ ToVerify
  \/ VerifyFail
  \/ HoldAdopt
  \/ SwapAdopt
  \/ SwapCaches
  \/ \E r \in Requests : RequestStart(r)
  \/ \E r \in Requests : RequestComplete(r)
  \/ ReplaceCommit
  \/ ToggleNoise

(* Quantified fairness shorthands - one conjunct per mechanism.            *)
AnyAdoptStep ==
  \/ SeePointer
  \/ DeriveUnchanged
  \/ DeriveFail
  \/ ToPrewarm
  \/ PrewarmFail
  \/ ToVerify
  \/ VerifyFail
  \/ HoldAdopt
  \/ SwapAdopt
  \/ SwapCaches

AnyReconcile == ReplaceCommit

Spec ==
  /\ Init
  /\ [][Next]_vars
  (* The transaction chain never wedges.                                    *)
  /\ ( []<>( <<AnyAdoptStep>>_vars ) ) \/ ( <>[]( ~ENABLED <<AnyAdoptStep>>_vars ) )
  (* In-flight requests always complete - per request: RequestStart keeps   *)
  (* re-adding requests, so a quantified shorthand's "some firing" would    *)
  (* never force THIS request's completion.                                 *)
  /\ ( []<>( <<RequestComplete("r1")>>_vars ) ) \/ ( <>[]( ~ENABLED <<RequestComplete("r1")>>_vars ) )
  /\ ( []<>( <<RequestComplete("r2")>>_vars ) ) \/ ( <>[]( ~ENABLED <<RequestComplete("r2")>>_vars ) )
  (* The reconciler's tick always runs when it can commit.                  *)
  /\ ( []<>( <<AnyReconcile>>_vars ) ) \/ ( <>[]( ~ENABLED <<AnyReconcile>>_vars ) )

------------------------------------------------------------------------------

(* Per-instance temporal properties (everystate quirks).                   *)

AdoptEventuallySettles == []( (adoptPhase # "idle") => ( <> ( adoptPhase = "idle" ) ) )

RequestsComplete_r1 == []( (req["r1"] # NoGen) => ( <> ( req["r1"] = NoGen ) ) )

RequestsComplete_r2 == []( (req["r2"] # NoGen) => ( <> ( req["r2"] = NoGen ) ) )

(* A hold resolves once the pointer settles: if the published pointer      *)
(* stays at p forever and a hold is armed at some point, the ledger        *)
(* eventually clears. Under infinite re-publishing the env may re-hold     *)
(* forever - that is the operator publishing, not a wedge; the machinery   *)
(* lifts every individual hold.                                            *)
HeldResolves_1 == []( ( ( [] (published = 1) ) /\ held ) => ( <> ( ~held ) ) )

HeldResolves_2 == []( ( ( [] (published = 2) ) /\ held ) => ( <> ( ~held ) ) )

HeldResolves_3 == []( ( ( [] (published = 3) ) /\ held ) => ( <> ( ~held ) ) )

Liveness ==
  /\ AdoptEventuallySettles
  /\ RequestsComplete_r1
  /\ RequestsComplete_r2
  /\ HeldResolves_1
  /\ HeldResolves_2
  /\ HeldResolves_3

=============================================================================
