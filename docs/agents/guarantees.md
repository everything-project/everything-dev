# The guarantee ledger

What a green check means. Companion to [testing.md](testing.md) (which layer
owns a test) and [change-placement.md](change-placement.md); ratified by
[ADR 0068](../adr/0068-formal-verification-program.md). One row per guarantee:
the invariant claims, the evidence artifact, the tier, and the holes. A test,
suite, or model that is not ledgered is not evidence — if you add one, add its
row.

Evidence tiers (ADR 0068): `model-checked` — exhaustive within the recorded
bounds; `conformed` — a recorded real run is a legal behavior of the spec;
`journey-tested` — a real-stack suite covers it; `smoke-tested` — the deploy
smoke / boot gate; `unverified` — named as such, never silently upgraded.

Tiers compose upward only, and every tier's hole is stated. The strongest
current guarantee is the ADR 0046 verification spine; the weakest surfaces are
named so nobody mistakes a green check for a proof.

| Guarantee | Claims | Evidence artifact | Tier | Holes |
|---|---|---|---|---|
| **Verification spine** (ADR 0046) | bytes ↔ digest (`Verifier` engine: SRI fetches, `Verified<T>` branding, digest cache, tagged errors) | `packages/everything-dev/tests/unit/verify-engine.test.ts` | journey-tested | none named |
| | config → manifest → files (the walker's three depths, per-leg reporting) | `verify-chain.test.ts` | journey-tested | none named |
| | attribution (signing, unregistered keys, rotation, tampered documents) | `manifest-signature.test.ts` | journey-tested | none named |
| | composition identities (pointer vs deployment digests and their documented relation) | `digest-identity.test.ts` | journey-tested | none named |
| | served bytes in the MF pipeline (every registered byte verified at fetch time) | `federation-integrity.test.ts` | journey-tested | none named |
| | identity wiring (stored-state planes recompute `pointerDigest`) | `boot-snapshot-schema.test.ts`, `composition-lockfile-schema.test.ts` | journey-tested | none named |
| **Route composition** (ADR 0067) | core-wins, cascade, peer-collision throw, mount shadow, order-independence over the bounded composition space | `formal/specs/RouteGraph.tla` | model-checked | bounds: 3 sources, 1 mount, 2 path segments; deeper nesting extends the model first |
| | the static composition map agrees with the real engine | `packages/everything-dev/tests/unit/composition-map.test.ts` | journey-tested | fixture parity, not exhaustive — the spec covers the rules both implement |
| **Port allocation** (ADR 0012) | disjoint blocks, pinned-is-exact, drift-is-announced, allocation always resolves | `formal/specs/PortBlocks.tla` | model-checked | the plugin tail rides the block; not separately modeled |
| | real kernel behavior (dual-stack probe, foreign listener, stale claim) | `packages/everything-dev/tests/unit/port-allocation-kernel.test.ts`, `acquire-block.test.ts` | journey-tested | sampled interleavings — the spec covers the orderings |
| **Release train** | smoke before promote, rollback after red smoke, npm before bundles, version tags append-only, no stranded release | `formal/specs/ReleaseTrain.tla` | model-checked | prerelease/pre.json semantics modeled away |
| | the train's leg orchestration against real storage | `packages/everything-dev/tests/integration/release-publish.test.ts`, `aborted-train.test.ts`, `packages/everything-dev/tests/unit/train-invariant.test.ts` | journey-tested | sampled orders |
| | the shipped artifact boots and serves (identity-driven smoke: health, SSR, OpenAPI, mf check) | `bos deploy --smoke` | smoke-tested | probes only — a bug past the probes ships |
| **Snapshot swap under traffic** (host serving plane, C7) | no request captures a half-applied generation; in-flight requests complete against their capture; at most the serving + pre-warm generations hold live caches; the transaction never wedges; a held coordinator resolves once the pointer settles | `formal/specs/SnapshotSwap.tla` + `formal/traces/snapshot-swap.jsonl` (the swap-under-traffic run conformed) + `host/tests/unit/serving-swap-under-traffic.test.ts`, `snapshot-reconciler.test.ts`, `host/tests/integration/ssr-generation-swap.test.ts` | model-checked + conformed + journey-tested | the guarantees are one atomic Ref write deep — the `split` anti-pattern (two-step flip) violates capture coherence, formalized; the reconciler's clear-on-commit is load-bearing (`noclear` loops) |
| **Dev session lifecycle** (ADR 0012) | no two live sessions claim a port; every orphaned child eventually reaped; kill always completes and is idempotent; quit always finishes teardown; a crashed unit's surviving group members are reaped before its replacement spawns; a still-bound owned port is reaped at teardown (lsof owner, SIGKILL, re-probe) | `formal/specs/DevSession.tla` + `formal/traces/dev-session-*.jsonl` (real Go process-death runs conformed) + `tests/unit/dev-session-processes.test.ts` (the crash-restart group reap, verified red without the fix) | model-checked + conformed + journey-tested | the orphan guarantee is carried by the child-side ppid watchdog **by convention** for detached, watchdog-less descendants holding no port (formalized: `DetachWatchers = TRUE` violates liveness; #1275 hazard 1) — the port-holding leak is closed by the teardown backstop and the crash-restart reap |
| | real process trees: group kill, escalation ladder, adoption of dead sessions' orphans | `tests/regression/framework/` (Go process-death plane), `packages/everything-dev/tests/unit/dev-session*.test.ts`, `process-kill.test.ts` | journey-tested | sampled interleavings |
| | the session's `ready` flag is the boot-readiness authority — `awaitRegistryEntry` polls `entry.Ready && len(entry.ChildPids) > 0`, never map emptiness | `tests/regression/framework/stack.go` (`awaitRegistryEntry`, since #1270) + `formal/specs/DevSession.tla` (`RecordMode = "readygated"` proves the write-side alternative too) | journey-tested | the TS write schedule stays incremental by design (documented at the Go contract); a stale snapshot can still miss a post-ready restart spawn — that is the watchdog's job |
| **PGlite data-dir lock** (ADR 0038/0044) | at most one live holder per data dir | `formal/specs/PgliteLock.tla` + kernel flock fix | model-checked (fixed design) | the shipped lockfile `rename`-steal admits a reachable double-hold (needs three contenders + a stale lock) — the flock fix is the ratified direction |
| | two-process repro: live-holder refusal, kernel release on death | `packages/everything-dev/tests/unit/db-lockfile.test.ts` | journey-tested | sampled |
| **Init born-healthy** | every `bos init` gate: scaffold → links → install → types → typecheck → build → boot → browser render → upgrade-check | `formal/specs/InitBoot.tla` (the pipeline: gate order, the single preflight list, seed-before-spawn, boot resolution) + `formal/traces/init-boot.jsonl` (a real boot conformed) + `packages/everything-dev/tests/integration/init.matrix.test.ts`, `init.boot.test.ts`, `provider-replacement.test.ts` (the artifact reality, decision lanes) | model-checked + conformed + journey-tested | one sampled lane per level for the artifact half; load-sensitive (bumped budgets, #1215) — the CI lane moved off per-PR to the decision lanes (#1383) |
| **Upgrade & sync** | pin immutability, stamp refusal, sync conflict detection, release-manifest resolution | `packages/everything-dev/tests/integration/platform-upgrade-e2e.test.ts`, `child-upgrade-realign.test.ts`, unit suites | journey-tested | ~25 sampled incident replays — a lineage state machine no model covers yet |
| **Auth (provider-agnostic)** | anonymous refused, session accepted | `tests/regression/browser/specs/*` (auth-redirect, logout, device-link, api-key-auth), `api/tests` | journey-tested | per-route permission enforcement is walked exhaustively by `api/tests/permission-matrix.test.ts` — principal × procedure over the composed router, denials attributed in `walk.ts` |
| **Composes and boots** | composed SSR/CSR journeys render, hydrate, degrade per-source; session recovery | `tests/regression/browser/specs/ssr-compose.spec.ts`, `csr-compose.spec.ts`, `dev-ssr-hydration.spec.ts`, `packages/everything-dev/tests/ui/*` | journey-tested | malformed-compose-payload fallback has no real-stack spec (the unit tautology was fixed in #1385); the degraded paths beyond the fixture set are unverified |
| **Registry discovery** | concurrent discovery dedupe, stale-on-refresh-failure, last-good-runtime serving | `plugins/registry/src/__tests__/registry.test.ts` | journey-tested | hand-sampled interleavings of a concurrent-refresh protocol — a spec candidate, no ticket yet |
| **Agent fence** (ADR 0077, `lint:context`) | the ratchets refuse planted violations — plain `.handler(async)` routes, agent-facing byte growth, new unbaselined files, over-ceiling skill bodies — and stay wired into `pnpm run lint`, lefthook, and CI | `tests/regression/lib/fence-canary.test.mjs` (planted detections + clean-control guard runs + wiring assertions) | journey-tested | syntax-level detection only — helper-wrapped handlers escape (ADR 0077); untracked violating files are invisible until commit; the wiring is asserted textually, not behaviorally |
| **Declared-version coherence** (ADR 0084) | local plugin uis resolve the singletons the serving core ui embeds, and local origins agree pairwise (`findVersionConflicts`); the dev boot gate refuses on it, doctor's verdict renders it | `tests/unit/composition-verdict.test.ts`, the dev boot gate, `bos doctor` | journey-tested | resolution-level mismatches only — range drift rides the release compat gate (ADR 0034) |

## Operating rules

1. Every test names the guarantee it evidences (testing.md); the name joins the
   row above.
2. No test mocks the framework's own modules where a real-stack test covers the
   same command (#1369 is the standing audit; its delete list rides that
   ticket).
3. A guarantee or invariant is never deleted or weakened to make a check pass —
   fix the code, move the tier honestly, or record a finding.
4. New models: one ticket, one `.tla` + a `.cfg` per design variant, the
   mapping table in the module header (ADR 0067), findings on the ticket in the
   PGlite-finding format, a row here.
