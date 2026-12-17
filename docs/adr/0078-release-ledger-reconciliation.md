# 0078 — The release ledger and full-scope reconciliation

Date: 2026-12-17
Status: Accepted

Depends on: [ADR 0034](0034-platform-release-manifest.md) (the platform release manifest — the ledger this ADR defines reconciliation against), [ADR 0046](0046-verification-spine.md) (the verification spine — the invariant this ADR extends), #575 (the single train).

## Context

A release is not one write. The train materializes one framework version across six artifact stores: the npm package registry (packages + dist-tag), the FastKV pointer (the moving `manifest.json` tag), the FastKV version record (`versions/<v>.json` — the immutable ledger), the container registry (version image tags), the git-tag/release store (the canonical `v<version>` release), and the release's reproducibility assets (the six starter lockfiles).

The train's decision core reconciled only two of the six (npm, pointer), and its post-train invariant verified only four. The gap became real on 2026-12-17 (run 50106906014): the publish leg's starter-lock generation installed children pinned to the versions published *seconds earlier*; npm's metadata CDN had not propagated them (`No matching version found for everything-dev@2.0.0-rc.50`), the leg failed, and the run died between the per-package tags and the canonical tag. The stranded state was worse than the failure:

1. The canonical tag and the lock assets were never written — a **partial release**. Children pinning `release: "2.0.0-rc.50"` resolve their record loud (correct), but release-scoped sync hard-fails on the missing `v<version>` ref — the exact failure ADR 0034 pt 4 created the canonical tag to prevent.
2. Re-dispatch — the documented recovery — **silently certified the stranding**: npm had converged, so the publish leg's gate (`npmOwed`) skipped the leg entirely; the pointer moved; the invariant (npm == pointer == slot == image) passed. A green run over a permanently incomplete release. The recovery claim "every leg is idempotent" was true of the steps and false of the gates: the steps converge, but a leg gated on another store's drift never runs.

The underlying reading mistake: the leg treated `npm publish` success as read-your-writes on the registry. Package registry metadata is eventually consistent (observed lag that day: 15+ minutes; tarball URLs, being per-version and cache-cold, were available immediately).

## Decision

**The version record is the ledger; every other store is a materialization of it; and the train converges materializations, not events.**

1. **Full-scope delta.** The release delta enumerates all six stores. `computeOwedWork` gains `releaseTagOwed` and `releaseAssetsOwed` (read off the GitHub release: the canonical tag's existence and the six `${key}.pnpm-lock.yaml` assets), plus `publishOwed` — the union that gates the publish leg. Unknown reads (registry unreachable, token absent) stay not-owed, matching the npm tolerance; the train invariant fails loud on them instead — a release never certifies green over an unverified record.
2. **Level-triggered legs.** The publish leg gates on *its own* stores' drift (`publishOwed`), never on another store's. Every step inside it is idempotent (publish skips published versions, `ensureRelease` skips existing releases, lock generation regenerates), so a rerun completes whatever a dead train left partial. This is the Kubernetes controller property — converge on current state, not on events.
3. **The invariant covers the whole release record.** The post-train consistency check adds a release-record leg: the canonical `v<version>` release must exist and carry all six lock assets. A partial release can no longer certify green.
4. **Ordering by blast radius.** Inside the publish leg: packages → per-package tags → canonical tag (cheap, synchronous stores) → lock assets last (the only step with an eventually-consistent dependency). The canonical tag is registry-independent and must never be held hostage behind the fragile step.
5. **Retry the operation, not a proxy.** Lock generation retries on failure with backoff (3 attempts, `BOS_STARTER_LOCK_ATTEMPTS`), because the ground truth is the install itself — a cache-busted probe passing does not prove the read the installer will perform will be fresh. The budget is deliberately bounded, not infinite: propagation can exceed any budget (it exceeded 15 minutes that day), and past the budget the leg fails loud — with the gates from (2), re-dispatch converges the remainder. Lockfiles missing cost children only the frozen-install fast path (they fall back to resolving live); a missing tag breaks children outright, which is why the tag moves ahead of the assets.

## Consequences

**Positive.**

- "Recovery is re-dispatch from HEAD" becomes true for the whole release, not just the publish step: any interrupted train converges on the next run, in place, with no hand-pushed tags.
- The silent-green stranding class is closed twice over: the delta sees the drift, and the invariant refuses to certify over it.
- The vocabulary aligns with the industry's: drift detection, reconciliation, level-triggered convergence — the same mental model as the platform's own runtime reconciler and GitOps generally.

**Negative / accepted costs.**

- A deterministic lock-generation failure (e.g. a scaffold bug) burns the retry budget before failing loud — the retry does not classify failure causes because the child script's error surface does not separate propagation lag from real breakage. Accepted: the budget is minutes, and misclassifying real breakage as lag (or vice versa) is worse than spending them.
- Metadata-only drift outside a train interruption (someone deletes a release by hand) heals only when a later release leg runs, since the artifact surfaces do not flip `release` (any train interruption leaves the pointer behind, so `release` is already true when the drift is real). Deletion outside the train is caught by the invariant, not auto-healed.
- The six lock-asset keys are mirrored as literals in the zero-dependency invariant script; the matrix in `STARTER_LOCK_MATRIX` stays the source of truth, and the mirror must move with it.

## References

- The delta: `scripts/train-owed-work.mts` (`probeReleaseArtifacts`), `packages/everything-dev/src/services/deploy/owed.ts`.
- The converging leg: `scripts/publish-release-packages.ts` (ordering, retry).
- The verification: `scripts/train-invariant.mjs` (`releaseRecordLeg`), the invariant job in `.github/workflows/deploy.yml`.
- The ledger: `packages/everything-dev/src/services/deploy/platform-manifest.ts`, the pin resolution in `packages/everything-dev/src/services/resolution/published-config.ts`.
- The incident: run 50106906014 (2026-12-17), the rc.50 stranding.
