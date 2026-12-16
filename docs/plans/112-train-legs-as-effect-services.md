# 112 — Train legs as Effect services: decomposing `runPublishTrain`

> **Progress note (2026-12-15).** L1, L2, L3.1, the vocabulary sweep, L4, L5,
> L3.2a and L6.1 are merged (#1541–#1556). `PublishContext` is landed (#1568).
> The step-list wrap was attempted twice and reverted — the mechanical
> text-surgery approach failed on this file (see "Decomposition, revised" below).
> **L3.2 is now file-extraction, not text-wrapping.** The file-extraction L3.2
> landed as #1573 (the publish/ package) + #1572 (the boot gate unifies) on
> 2026-12-15. Remaining: L6.2.

Written 2026-12-14 against commit `9b05bfc7` (origin/main tip). Implements
[issue #1469](https://github.com/everything-project/everything-dev/issues/1469);
the deploy-plane twin of plan [111](./111-one-verdict-one-wire.md)'s idiom.
Unblocks [#1495](https://github.com/everything-project/everything-dev/pull/1495):
its per-remote-keys write landed as the `collectRegistryKeyEntries` seam
(#1555) — implemented in #1562/#1567.

## Premise (verified 2026-12-14 on `9b05bfc7`)

`runPublishPipeline` (publish.ts, ~1,240 lines) is one async function;
`runPostPublish` (post-publish.ts, ~500 lines) is the second half. Effect
adoption in `src/services/deploy/`: 5 of 34 files at the time of writing.
The plumbing inventory: ~31 try/catch sites, 17 hand-mapped string error
kinds, four hand-rolled poll loops, a hand-rolled upload slot limiter, ~15
`instanceof Error` ternaries, and a `rollback-flow.ts → train.ts` import
back-edge. The merged stack retired the plumbing (typed errors, the poll
engine, the fiber pool, the render seam, `PublishContext`) but the body is
still one function.

## Decomposition, revised

The step-list *wrap* — slicing the monolith's text into closures — failed
twice: the phases share mutable closure state, the blocks interleave with
setup machinery, and scripted block-matching over 1,500 lines with nested
template literals drifted on every pass. The conversion is **file
extraction**: write the stages as new modules first, then shrink
`runPublishPipeline` to the orchestrator that calls them. Code motion
between files, typecheck between each — the failure mode that killed the
wrap cannot recur.

### The stage files

`services/deploy/publish-stages/` — each module exports one async stage
function over the shared `PublishContext`; the orchestrator owns the walk.

| Module | Contents (moved from runPublishPipeline) | ~Lines |
|---|---|---|
| `build-stage.ts` | codegen + `buildService.buildTargets` with the `onWorkspaceBuilt` hook (#430), the failure block, the post-build config refresh | ~150 |
| `upload-stage.ts` | `uploadOneWorkspace`, the semaphore/fiber pool, `startUpload`, the drain with ordered reassembly, the failure throw | ~200 |
| `content-stage.ts` | the content-sources run + wiring | ~60 |
| `payload-stage.ts` | the exactPayload/merge/raw assembly, integrity write-back, staging stamp, canonicalize | ~140 |
| `release-stage.ts` | release-scoped remote stamping (warn-and-continue) | ~50 |
| `verify-stage.ts` | boot-shape walk + verify, pin verification, composition gate | ~140 |
| `registry-write-stage.ts` | entries assembly (config, discovery, digests, diff, lockfile, record, platform tag, tombstone, the #1495 keys slot), platform manifest (owed, truth gate, compat window) | ~280 |
| `submit-confirm-stage.ts` | signing dispatch, the atomic submit, the confirm machine, the terminal-tx resubmit, persist closures | ~180 |

Plus `publish-context.ts`: the `PublishContext` type + `makePublishContext`.
`runPublishPipeline` becomes the orchestrator: preflight → context → the
ordered stage list with skip predicates → the walk. The `PublishService`
tag stays the entry; `DeployService` composes it unchanged.

### The contracts

Stages read/write `PublishContext` fields; the orchestrator owns the
handoffs between planes (the build stage's `onWorkspaceBuilt` hook starts
the upload stage's pool — #430's pipelining stays explicit at the
composition site, not buried mid-stage). Per-stage field sets are
documented on each stage; narrowing to `Pick<PublishContext, …>` follows
once the stages settle.

## What improves beyond the refactor

- **Testability**: each stage is unit-testable from a context fixture —
  build-stage with a fake `buildService`, upload-stage with a fake storage
  seam, verify-stage with canned boot/pin verdicts. Today every test runs
  the whole pipeline.
- **The step list is data**: order and skips declared in one array, with
  names for spans and telemetry.
- **The #1495 seam has a home**: the registry-keys merge lives in
  `registry-write-stage.ts` next to the entries it extends.

## Constraints that must survive (unchanged)

1. Build→upload pipelining: `onWorkspaceBuilt` starts uploads mid-build (#430).
2. `platformEntries` assemble in target order, byte-identical; first failure
   in that order is the one thrown.
3. Upload rejections stay retained in the fiber map.
4. The idempotency check stays a second fetch.
5. The release classifier never guesses.
6. `exactPayload` skips four gates by design; `restorePlatformPointer` rides
   the same atomic write.
7. The red-smoke rollback stays a publish-plane effect.
8. The release decision flows build→wire as context.
9. Boot-check and composition share one walk.
10. Staging snapshot stays awaited; the cold-read default stays.
11. Zero-upload trains never merge integrity state.
12. Only keys in `targets` upload.

## What improves beyond the refactor

- **TestClock determinism** for every deadline.
- **Typed failure paths**: every reason constructible in a unit test.
- **Orchestration at the seam** through `DeployService` with a fake
  `PublishService`.
- **Spans** per stage — leg timings without new logging.
- **Abort semantics**: fiber interruption + finalizers replace ad-hoc aborts.

## Gates

- `pnpm run typecheck`, `pnpm run lint`, the everything-dev suite, stdout
  snapshots byte-identical.
- No behavior change: same FastKV payloads, manifest bytes, exit codes,
  failure-kind strings.
- L3.2 additionally: a manual `bos deploy --smoke` dry run against a
  throwaway config.

## Non-goals

- No #1495 implementation beyond the landed seam. No `image.ts` pass. No
  host changes; no flag, exit-code, stdout, or wire changes.
