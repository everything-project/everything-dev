# 112 — The deploy train as two deep modules

Written 2026-12-14 against commit `9b05bfc7` (origin/main tip). Implements
[issue #1469](https://github.com/everything-project/everything-dev/issues/1469);
the deploy-plane twin of plan [111](./111-one-verdict-one-wire.md)'s idiom.
Unblocks [#1495](https://github.com/everything-project/everything-dev/pull/1495):
its per-remote-keys write lands as a declared pipeline leg (L3/L4), per the
[#1444 decision](https://github.com/everything-project/everything-dev/issues/1444#issuecomment-7633065881)
(keys stay a mirror; every key write names its block height).

## Premise (verified 2026-12-14 on `9b05bfc7`)

`runPublishTrain` (train.ts L216–1458) is a ~1,240-line async function;
`runPostPublishLegs` (legs.ts L406–913) is the second half, with exactly one
production caller (handlers/deploy.ts:512). Effect adoption in `src/services/deploy/`:
5 of 34 files. The plumbing inventory: ~31 try/catch sites, 17 hand-mapped string
`TrainErrorKind`s, `built/skipped/deployResults` snapshotted into all 20 error
constructions (`memoryBackendAbort` exists only for that), four hand-rolled poll loops
each with injectable `sleep`/`now`, a hand-rolled upload slot limiter, ~15 copies of
the `instanceof Error` ternary, six `"Config published but …"` prefixes, and a
`rollback-flow.ts → train.ts` import back-edge.

The two planes have different failure semantics, and the wire contract already says
so: a publish that lands but whose legs fail reports `status: "published"` + `error`
(exit 1), a full deploy reports `deployed`, a refused train reports `error`. Publish
is also atomic-ish at the pointer while legs are not — "config published but" is a
real, reported state.

## Shape — designed three times

**Rejected: per-leg service tags** (~11 new tags). Legs have one adapter each — a
hypothetical seam. Tags would make the train's internals public interface and
re-create the deps structs the refactor deletes.

**Rejected: ~13 per-cause error classes.** No recovery site discriminates on cause:
errors propagate uncaught through the pipeline; the boundary folds uniformly; the
renderer keys on the reason string. Typed tags buy no recovery, only definition count.

**Rejected: one `DeployTrainService` with `publish` + `deploy` methods.** The name
contradicts the glossary — "train" is the whole pipeline; publish is a train *stage*
(GLOSSARY: "dev/build/upload/publish are train stages, not legs"). And the fold makes
the publish→legs handoff untestable: orchestration tests could not fake publish.

**Chosen: `PublishService` + `DeployService`, legs internal.**

- **`PublishService`** (the incumbent `DeployTrainService`, renamed — it has only ever
  wrapped the publish stage): preflight → build → upload → gates → submit → confirm,
  ending in the atomic FastKV write. Four production consumers make this the real
  seam: the deploy handler, the publish handler, rollback (via rollback-flow), and
  plugin admin (`bos plugin publish`).
- **`DeployService`** (new): composes publish + the post-publish legs, owns the
  cross-plane context (the publish result — `releaseLeg`, `pointerDigest`, `diff`,
  `frameworkVersion` — flows into the leg list as context, not as handler-threaded
  parameters), and owns the `ConfigPublishedBut` failure wrapper. One production
  caller (the deploy handler) plus the orchestration tests fake `PublishService` —
  two adapters, a real seam.
- **The post-publish legs are internal structure, not a third service.** Legs are
  records in a declarative list — `{ name, run, skip? }` over an immutable
  `TrainContext`; the ~14 `let` variables become its typed fields. Order, skips, and
  the `exactPayload` recovery gates are declared, not sequenced.
- One error: `PublishError` (renamed from `PublishTrainError` — in-repo only: the
  wire carries `kind`/`status` strings, never the tag), payload = `reason` — a
  17-variant discriminated sum where each variant carries its own typed context
  (replaces the string union + stringly `error` + five optional snapshot fields).
  Wire `kind` = the variant tag, verbatim; guidance table keys unchanged. Progress
  snapshots read from a `Ref<TrainProgress>` at the boundary — 20 construction sites
  become one.
- One poll engine: `waitFor({ sample, decide, schedule, budget })` (~15 lines over
  `Effect.repeat` + `Schedule` + `Effect.timeout`). The four loops (confirm,
  promotion probe's adaptive 10s/2s, adoption, railway watch) become configs; their
  decision functions already exist as pure exports and stay. Terminal-tx resubmit is
  a length-1 schedule. SRI fetch retry is `Schedule.recurs(3) ⊕ Schedule.linear(1s)`
  (attempt count preserved).
- Seams that already earn their keep stay tags or adapters: `BundleStorage`,
  `RegistryStore`, `SignerService`, `PreflightService`, `BuildTrainService` (optional),
  `DeployTrainRenderService` → `DeployRenderService`, smoke's `DockerAdapter`,
  hydration's `HydrationBrowser`. Beyond the two service tags, **zero new tags**.
  Tests fake at these I/O seams (the `deploy-train-service.test.ts` Layer pattern),
  not per-leg.
- Services stop printing: all ~78 direct print sites move to outcome objects +
  `cli/render` implementations of the existing render seam; stdout snapshots prove
  byte-identical output. `formatNearError`'s string sniffing retires (signer failures
  arrive tagged); `delegate-signer.ts` migrates off `output.ts`.
- Naming: "train" stays where the glossary puts it — the whole pipeline, in docs,
  workflows, and script names (`train-invariant.mjs` keeps its name). The two
  services are named for their planes.

## Progress (2026-12-15)

L1 (#1541), L2 (#1543), L3.1 (#1545), the vocabulary sweep (#1546), L5
(#1549), L4 (#1554), L3.2a — the #1495 seam (#1555), and L6.1 (#1556) are
merged. L3.2 proper landed as #1573 (the publish/ package — `PublishContext`
extracted, the declared step walk) and #1572 (the boot gate unifies, the pin
refusals share one wording). #1495's implementation landed against the seam:
#1562 writes one registry key per remote in the same atomic write, and #1567
makes the hosted rollback tombstone the dropped keys. The renames went
further than drafted: `TrainReason` →
`PublishReason`, `TrainErrorKind` → `PublishErrorKind`, `BuildTrainService`
→ `BuildService`, `DeployTrainRender(Service)` → `DeployRender(Service)`,
`train.ts` → `publish.ts`, `legs.ts` → `post-publish.ts`,
`upload-leg.ts` → `upload.ts`, `content-leg.ts` → `content.ts`.
`confirmPublish` stays a state machine (amended from L5's bullet — it was
never a naive loop). The poll engine's `delay` is a function of the last
sample, not a static schedule. Remaining: L6.2 (the preflight/smoke/
delegate-signer planes + the data-driven formatters), and the terminal-tx
resubmit as a length-1 schedule when the submit step lands.

## Legs (six PRs, merged in order; main moves through deploy/ fast — keep slices small)

- **L1 — the publish seam.** `DeployTrainService` → `PublishService` (mechanical:
  handlers, plugins-admin, tests); `TrainDeps` + `realTrainDeps` → I/O resolves from
  the existing tags; `publishToFastKv` folds into `PublishService` (rollback-flow
  yields the tag — the import back-edge inverts). Tests swap the struct-spread
  pattern for Layer fakes.
- **L2 — the error sum.** `PublishTrainError` → `PublishError` with `TrainReason`
  variants carrying typed contexts; `Ref<TrainProgress>` kills the 20-site snapshot
  and `memoryBackendAbort`; `MISSING_MANIFEST` becomes a variant, not a string
  sentinel; the six `"Config published but"` prefixes become one typed wrapper; the
  fabricated `kind:"submit"` escape gets its deliberate fate.
- **L3 — the publish pipeline.** `runPublishTrain` → leg list + `TrainContext`;
  uploads via `Effect.forEach({ concurrency })` with ordered reassembly
  (`upload-slots.ts` deleted; first-failure-in-target-order pinned by a
  byte-identical property test); the build→upload pipelining hook (#430) survives as
  the build leg's `onWorkspaceBuilt`; the rollback payload's
  `as unknown as BosConfigInput` cast becomes a real type; the two raw-exception
  escapes (`resolveSigningKey`, `generateCodeArtifacts`) get explicit typed fates.
  The registry-keys leg slot is declared here for #1495.
- **L4 — the deploy composition.** `DeployService` lands: `deploy(input)` composes
  publish + the post-publish leg list; `PostPublishLegsDeps` + `PostPublishLegsInput`
  + the `runPostPublishLegs` export die; `resolveDeployPlan`/`resolveRailwayStep`
  stay pure — their switch interpreters become leg runners; `promotionVerified`
  becomes context; the red-smoke nested rollback becomes a named leg; the
  `RAILWAY_TOKEN` env surgery moves behind the railway leg. Orchestration tests
  (today `deploy-legs.test.ts`) fake `PublishService` at the seam.
- **L5 — the poll engine + TestClock.** Four loops → configs; `Schedule` everywhere;
  the injectable `sleep`/`now` structs and fake walking clocks die; deadline,
  budget-clamp, and adaptive-interval paths become millisecond tests.
- **L6 — the render split.** Print sites → outcomes + `cli/render`; snapshots prove
  byte-identity; `formatNearError` retires; `delegate-signer.ts` migrates.

## Definition ledger

| Deleted | Added |
|---|---|
| `DeployTrainService` (renamed), `TrainDeps` + `realTrainDeps`, `PostPublishLegsDeps` + `realPostPublishLegsDeps`, `PreflightDeps`, 4 poll deps structs | `PublishService`, `DeployService` |
| `PostPublishLegsInput` (18 fields) + `runPostPublishLegs` export | `TrainContext`, `Leg` record, two leg lists |
| `TrainErrorKind` string union + stringly `error` + 5 optional snapshot fields, `PublishTrainError` name | `TrainReason` sum (17 typed variants), `TrainProgress`, `PublishError` |
| 4 poll loops + their verdict plumbing | `waitFor` engine (~15 lines) |
| `upload-slots.ts`, `memoryBackendAbort`, `publishToFastKv`, `format.ts` + `formatNearError`, `toResult()` spread idiom | — |
| 31 try/catch sites, 15 message ternaries, the double-wrap entry | one boundary fold |

Net ~1,400–2,000 lines deleted (~900–1,200 production, ~400–700 tests: the
`publish-*` vi.mock blocks and injected-clock harnesses collapse into Layer fakes +
TestClock). The inline formatters (~120 lines) move to `cli/render` rather than
delete.

## Constraints that must survive (implementing PRs carry this checklist)

1. Build→upload pipelining: `onWorkspaceBuilt` starts uploads mid-build (#430).
2. `platformEntries` assemble in target order, byte-identical; first failure *in that
   order* is the one thrown.
3. Upload rejections stay retained in the uploaded map (deleting the
   `.catch(() => {})` swallows failures and silently re-attempts).
4. The idempotency check stays a second fetch (preflight's read is
   normalization-sensitive; deduping would republish every run).
5. The release classifier never guesses — unreadable manifest tag throws.
6. `exactPayload` skips four gates by design; `restorePlatformPointer` rides the same
   atomic write (`null` = tombstone).
7. The red-smoke rollback stays a publish-plane effect — keep the behavior, name the
   leg.
8. The release decision decided at publish flows into the leg list as context —
   version/image tags move only on a verified release.
9. Boot-check and composition share one walk (a null shape with no boot rejection is
   itself a composition error).
10. Staging `stageBootSnapshot` stays awaited; the `uiOnlyDiff` cold-read default
    (unreadable ⇒ redeploy) stays.
11. Zero-upload trains never merge integrity state; the JSON-vs-TS split decides the
    `bos.config.json` write.
12. Only keys in `targets` upload — built-but-untargeted workspaces produce no entry.

## What improves beyond the refactor

- **TestClock determinism**: every budget (8-min promote, 10-min adoption, 120s
  confirm) becomes a millisecond test.
- **Typed failure paths**: all 17 reasons constructible in unit tests; the guidance
  table gets an exhaustiveness test over `TrainReason` (its arms are untested today).
- **Orchestration at the seam**: the publish→legs handoff, release gating, and
  `ConfigPublishedBut` become testable through `DeployService` with a fake
  `PublishService` — today they need 14 hand-faked dep functions.
- **Spans**: `Effect.fn` on both services + per-leg spans — deploy/ has zero spans
  today; leg timings surface without new logging.
- **Abort semantics**: fiber interruption + finalizers replace the ad-hoc abort
  machinery; `aborted-train.test.ts`'s MockStorage server stays and gains
  interrupt-mid-upload/finalizer assertions.
- **The outer nets stay**: exit codes, stdout snapshots, the release-gate
  `bos deploy --smoke` leg, and the nightly matrix run unchanged.

## Gates

- `pnpm run typecheck`, `pnpm run lint`, the `everything-dev` suite (incl.
  `deploy-legs`, `aborted-train`), stdout snapshots byte-identical.
- No behavior change: same FastKV payloads, manifest bytes, exit codes, wire
  `status`/`kind` strings. (The `PublishTrainError` → `PublishError` tag rename is
  the one deliberate in-repo surface move — it never reaches the wire.)
- L3/L4 additionally: a manual `bos deploy --smoke` dry run against a throwaway
  config.
- No changeset — internal refactor.

## Non-goals

- No #1495 implementation here — the seam only. No `image.ts` pass (a later idiom
  rider). No deploy/ → every-remote move (ADR 0072 keeps it in everything-dev). No
  host changes; no flag, exit-code, stdout, or wire changes. No renames of test
  files or scripts that carry "train" — the word belongs to the pipeline.
