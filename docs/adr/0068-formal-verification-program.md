# 0068 — The formal verification program — spec home, guarantee ledger, evidence tiers, and test rules

Date: 2026-12-07
Status: Accepted

Depends on: [ADR 0067](./0067-route-composition-formal-verification.md) (the
model-checker-of-record precedent this program generalizes), [ADR
0046](./0046-verification-spine.md) (the digest-chain verification spine, whose
name this program deliberately avoids), [ADR 0012](./0012-ports-as-scoped-resources.md).
Tracks: [#1375](https://github.com/everything-project/everything-dev/issues/1375)
(the map issue), ratified per [#1367](https://github.com/everything-project/everything-dev/issues/1367).

## Context

The test suite is ~112k lines against ~128k lines of source, and the 2026-12-05
test-strategy review (#1375) found its assurance concentrated in the weakest
form: hand-enumerated scenario tests. Every assertion is one sampled
interleaving — a run that was *possible*, never a proof that an interleaving is
*excluded*. Five TLA+ specs already existed (the PGlite lock, port blocks, the
release train, the registry, the route graph), had found real bugs the sampled
tests could not express (the lock's double-hold needs three contenders; the
suite's happy two-step contend cannot even state the violation), and none ran in
CI — ADR 0067's "re-run green" was a human obligation, not a gate. Meanwhile the
same review surfaced the complementary rot: 153 own-module mock sites, several
asserting behavior against a mock's own verdict (tautologies), and no naming
convention tying a test to the guarantee it evidences.

The #1384 flake (a probe-then-close port race) and the DevSession model (#1370)
landed the same week and both confirmed the pattern: infrastructure that lies by
timing, and protocol questions answered by sampling what a model checker answers
exhaustively in seconds.

## Decision

1. **Spec home: `formal/` at the repo root**, beside `tests/` and `scripts/`.
   The models span packages (`packages/everything-dev`, `host`, the train's
   scripts, `every-plugin`), so no single package owns them. The name avoids
   colliding with ADR 0046's "verification spine", which already owns the word
   *verification*. Layout:

   ```
   formal/
   ├── README.md        # run commands + the everystate quirks list
   ├── specs/           # one .tla per subsystem, a .cfg per design variant
   ├── conform/         # JSONL trace logger + `everystate conform` runner (#1372)
   └── traces/          # recorded traces from real-stack suites
   ```

   The five pilot specs move here from `docs/plans/formal-verification/` and
   `docs/plans/prototypes/route-graph-formal/` (#1368) and are gated in CI.
   `docs/plans/formal-verification/README.md` keeps the pilot narrative and
   results table; `formal/README.md` is the operating surface (run commands,
   quirks).

2. **The guarantee ledger lives at `docs/agents/guarantees.md`** — companion to
   [testing.md](../agents/testing.md) and
   [change-placement.md](../agents/change-placement.md). One row per guarantee:
   the invariant claims, the evidence artifact, the tier, and — honestly stated —
   the holes. The ledger is the index of *what a green check means*; a test,
   suite, or model that is not ledgered is not evidence.

3. **Evidence tiers**, each stating what it establishes and what it does not:

   | Tier | Establishes | Does not establish |
   |---|---|---|
   | `model-checked` | every behavior within the recorded bounds satisfies the invariants and liveness properties | the model matches the code — that is what `conformed` adds |
   | `conformed` | a recorded real-system run is a legal behavior of the spec | that every real run was recorded |
   | `journey-tested` | the named real-stack suite covers the claim on real artifacts | exhaustiveness — one sampled interleaving per assertion |
   | `smoke-tested` | the deploy smoke / boot gate rejects a broken artifact before promotion | anything past the probes it runs |
   | `unverified` | nothing — the claim is named as such | anything; it exists so the gap is visible, never silently passed off |

   Tiers compose upward only: a `model-checked` spec whose real runs are
   `conformed` is stronger than either alone. A tier is never claimed above the
   artifact that earns it.

4. **Test rules**, enforced the way `property-seed-pin.test.ts` enforces seed
   pinning — by a test that scans other tests, not by review etiquette:

   - **Every test names the guarantee it evidences.** Codified in
     [testing.md](../agents/testing.md) ("Every test names the guarantee it
     evidences"); the guarantee name is the join key into the ledger.
   - **No test mocks the framework's own modules where a real-stack test covers
     the same command.** The #1369 audit is the standing evidence base; the
     delete list rides that ticket.
   - **A guarantee or invariant is never deleted or weakened to make a check
     pass.** A red check is fixed by fixing the code, moving the evidence tier
     honestly, or recording a finding — never by editing the assertion.

## Consequences

- New models are their own tickets (#1370 DevSession — landed with the shipped
  design verified and two #1275 hazards formalized; #1371 SnapshotSwap; #1383
  InitBoot). A model lands with its mapping table (ADR 0067 convention), its
  findings recorded on its ticket in the PGlite-finding format, and its row in
  the ledger.
- `everystate conform` (#1372) is the model-to-code link: once it lands, a
  recorded real boot/train/swap run becomes a legal behavior of the spec, and
  the hand-written interleaving assertions those runs duplicate become
  deletable (#1369's bucket b).
- CI gates the specs (#1368): a model that is not run is not evidence — the
  five pilot specs never ran in CI, which is exactly the gap this program
  exists to close.
- The tiers give reviews a vocabulary: a PR that weakens a check names its tier
  change explicitly, and the reviewer reads the ledger row, not the diff, first.
