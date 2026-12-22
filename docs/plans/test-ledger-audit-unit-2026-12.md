# The #1369 delete-list audit — packages/everything-dev/tests/unit, classified against the guarantee ledger

The per-file audit issue #1369 asks for: every file in `packages/everything-dev/tests/unit`
classified as *which ledger guarantee it evidences, at what tier, and whether a real-stack
suite already covers the behavior*, then a delete list. Companion to
[test-trust-audit-2026-12.md](test-trust-audit-2026-12.md) (whose lens C scoped this tree and
predicted its outcome) and classified strictly against
[the guarantee ledger](../agents/guarantees.md) (ADR 0068). Read-only audit — no test was
edited or deleted; deletions are separate per-area PRs referencing this list, each gated on a
mutation pass (the issue's step 3).

**Scope:** 246 test files, ~54k lines. **Method:** every file read (describe/it surface +
`vi.mock`/`vi.spyOn` targets), joined against the ledger's evidence rows and the six
model-checked specs (`formal/specs/`: RouteGraph, PortBlocks, ReleaseTrain, PgliteLock,
DevSession, SnapshotSwap), then cross-grepped against the real-stack planes:
`tests/regression/framework|http/*.go`, `tests/regression/browser/specs/*`, `host/tests/**`,
`tests/integration/**`, `tests/ui/**`, `api/tests/`.

## Verdict summary

| Verdict | Files | Meaning |
|---|---|---|
| **DELETE-CANDIDATE** | **0** | no file meets the issue's bar: own-code mock (or pure example enumeration) **plus** a named superseding artifact covering the same behavior |
| KEEP-LEDGERED | 18 | named as evidence in the ledger (or the do-not-delete spine) — deletion requires a ledger row edit first |
| CONFIRM-VIA-MUTATION | 20 | class-(a)/(b)-shaped but no named superseder; the mutation pass decides — each row names the module to mutate |
| KEEP | 208 | sole or complementary coverage; zero or non-own-code mocks |

The headline finding **is** the zero: the prior audit's prediction holds at per-file
granularity. The 63 own-module mock sites in this tree are overwhelmingly *seam isolation
around a real module under test* (partial `importOriginal` wraps, designed DI seams,
network/process-boundary stubs) — the two-part deletion test fails on the second condition
everywhere: the mocked-around behavior either has no real-stack coverage at all (deleting
would strand it) or the file is ledgered evidence. The real bucket-a clusters named by the
trust audit (`ui/src/components/version-refresh-banner.test.tsx`, `host/tests/unit/snapshot-*`,
`plugins/auth/ui` facade happy paths) live **outside** this tree — they are the per-area
deletion PRs #1369 should spawn, not this list.

The issue's class (b) anticipated route-graph-covered deletions ("route-graph exists; DevSession
and SnapshotSwap are pending"). The per-file pass confirms why none materialized: the
hand-enumerated composition examples (core-wins, peer-collision, mount shadow) live in
`runtime-map.test.ts`, which the ledger names as the journey-tested fixture-parity evidence —
protected by operating rule 1. And `DevSession.tla`/`SnapshotSwap.tla` landed since the issue
was written (#1370/#1371), but their spec-covered planes are evidenced by the ledgered
`dev-session*`/`process-kill`/`acquire-block` files, not by stray example enumerations.

## The 20 CONFIRM-VIA-MUTATION items (the mutation-pass queue)

Each cites the superseding candidates to race the mutant against. A file graduates to
DELETE-CANDIDATE only if the named integration/law suite kills every mutant its assertions
target; otherwise it stays KEEP and the unique assertions are its evidence.

| File | Mutate | Race against |
|---|---|---|
| `deploy-legs.test.ts` | `src/services/deploy/legs.ts` | `tests/integration/release-train.test.ts`, `aborted-train.test.ts` |
| `publish-preflight-order.test.ts` | `src/services/deploy/train.ts` (preflight ordering) | same train suites |
| `deploy-train-service.test.ts` | `src/services/deploy/train.ts` (service layer) | `publish.subprocess.test.ts`, `release-train.test.ts` |
| `image-deploy.test.ts` | `src/services/deploy/image.ts` | `train-invariant.test.ts` + `ReleaseTrain.tla` ImageLeg |
| `publish-auth-guard.test.ts` | `src/services/deploy/preflight.ts` (auth-guard block) | `publish.subprocess.test.ts` |
| `publish-confirm-retry.test.ts` | `src/services/deploy/train.ts` (confirm retry) | `release-train.test.ts` + `publish-confirmation.test.ts` |
| `status-update-target.test.ts` | `src/services/status.ts` | none named (expect KEEP) |
| `owed-work.test.ts` | `conditionImageTags` in `src/services/deploy/image.ts` | `ReleaseTrain.tla` VersionTagOnlyAfterNpm |
| `train-owed-work.test.ts` | `scripts/train-owed-work.mts` (decision core) | `ReleaseTrain.tla` release-leg abstraction |
| `remote-config-resolution.test.ts` | `src/services/resolution/merge` + `src/handlers/config` | `extends-chain.test.ts`, `env-specific-extends.test.ts` |
| `config-resolved.test.ts` | `src/config` | `resolved-config-lifecycle.test.ts` (1:1 lifecycle duplicate) |
| `import-migrations.test.ts` | `reconcileMigrationChains` in `src/cli/import` | `import.workspace.test.ts`, `import-migration-chain.test.ts` |
| `auth-remote-name.test.ts` | `src/config` + `src/services/deploy/version-manifest` | none named (expect KEEP) |
| `near-signer.test.ts` | `src/services/auth/near-signer` (`classifyTransactionOutcome`, `resolveSigningStrategy`) | `near-cli.test.ts` (expect KEEP) |
| `composable-entry.test.ts` | `asComposableEntry` in `src/services/resolution/session` | `plugin-ui-runtime.test.ts`, `extends-chain.test.ts` |
| `upgrade-orchestration.test.ts` | `src/services/scaffold/upgrade-phases.ts` | `platform-upgrade-e2e.test.ts` (install-drift leg) |
| `upgrade-template-sync-gating.test.ts` | `upgradeTemplate` gating in `src/services/scaffold/upgrade.ts` | `platform-upgrade-e2e.test.ts`, `sync.template.test.ts` |
| `init-source-release.test.ts` | `resolveSourceReleaseStamp` in `src/services/resolution/init-source` | `init.composition.test.ts` (#1349/#1332 leg) |
| `seed-config.test.ts` | `src/services/resolution/merge.ts` (seed branches) | `seed-phase.test.ts` — its "seed config surface" block is **byte-identical** to this file (strongest deletion candidate in the queue) |
| `merge.test.ts` | `src/services/resolution/merge.ts` (merge branches) | `merge-properties.test.ts` laws + `extends-chain.test.ts` |

## Findings beyond the verdicts

**Ledger gaps (operating rule 1 — "not ledgered is not evidence"):**
- `property-seed-pin.test.ts` and `merge-properties.test.ts` are named in `testing.md` and on
  the do-not-delete list but have no explicit row in `guarantees.md`.
- The "Upgrade & sync" row's evidence cites an *unenumerated* "unit suites" bucket — tighten
  it to name the survivors (candidates: `upgrade-template-sync-gating`, `upgrade-migration`,
  `sync-snapshot-lockfile`, `upgrade-audit/*` step suites).
- Sole-coverage behaviors with no real-stack exercise anywhere: plugin add/remove
  (`plugins-ts-form`, `plugin-add-remove`), capability recipes (`capability-recipes`),
  manifest-discovered plugin stacking (`manifest-stacking`), and the source archive
  (`source-archive` — both train integration suites stub it with `source: "provided"`).
  These are coverage holes, not deletion opportunities; the ledger rule 2 fix is a
  real-stack test, not a deletion.
- `db-services.test.ts`'s "#1112 drizzle-kit data-dir lock" section behaviorally extends the
  ledgered lockfile plane through a second code path — candidate for the PGlite row as
  supplementary evidence.

**Ledger-shaped follow-ups, not deletions:**
- `integrity.test.ts` (streamed `maxBytes` SRI caps) is spine-family coverage no ledgered
  test covers — add to a spine row.
- `registry-wire.test.ts` references `rmSync`/`tmpRoot` with no import and no assignment — a
  latent `ReferenceError` in a dead guard (test bug; ticket-worthy, unrelated to deletion).
- `upgrade-catalog-drift.test.ts` and `upgrade-migration.test.ts` test `diffCatalogEntries`
  with near-identical cases — fold one into the other (intra-suite, not cross-tier).
- `dev-host-pin-boot.test.ts`'s `pinnedManifestDocumentUrl` describe block is covered for
  real by `platform-upgrade-e2e.test.ts` — a block-level trim candidate; the file stays
  (its `spawnRemoteHost` block is sole coverage anywhere).
- A lineage/extends-merge TLA+ spec (Registry-style) would convert `merge.test.ts` and
  `registry-resolution`/`platform-resolve` caret/tilde enumerations into class-(b)
  candidates — the ledger's existing "a lineage state machine no model covers yet" hole,
  formalization candidate alongside `detect-changes` path-grouping.

## The list (file → guarantee → verdict)

Terse reasons; bare names relative to `packages/everything-dev/tests/unit/`.
"LEDGERED" = named evidence artifact in `docs/agents/guarantees.md` (or the do-not-delete
spine); "mocks" = own-`src` `vi.mock`/`vi.spyOn` targets only.

### Deploy / publish / release / train

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| deploy-legs | pointer (partial) | CONFIRM | rollback/manifest-leg cluster overlaps the real-pointer train suites; ordering legs may be unique |
| publish-preflight-order | 9 own modules | CONFIRM | heaviest mock density over a pipeline the train suites run real; abort orderings unpinned elsewhere |
| deploy-train-service | 3 own modules (partial) | CONFIRM | error-mapping/dry-run wiring only pinned here; boundary mocked identically by train integrations |
| image-deploy | utils/run (full) | CONFIRM | `computeImageTags` examples enumerate a policy `ReleaseTrain.tla` checks at state level; CLI arg-vector wiring unique |
| publish-auth-guard | delegate-signer (full) + 2 partial | CONFIRM | pass path covered real by the dist-CLI smoke; error paths unpinned |
| publish-confirm-retry | 5 own modules | CONFIRM | state machine beneath it covered twice; only the resubmit-once decision may be unique |
| deploy-diff | — | KEEP | real modules, tmpdirs; diff algorithm sole coverage |
| deploy-manifest-verify | — | KEEP | fetch-failure/mismatch taxonomy pinned nowhere else |
| deploy-output | — | KEEP | pure formatting helpers |
| deploy-promote-probe | — | KEEP | rotation-trap logic sole coverage |
| deploy-record | — | KEEP | schema-authoring side; reader side in `api/tests/deploy-history` |
| deploy-smoke | — | KEEP | only pin on the gate's diagnosis decisions |
| deploy-train-render | — | KEEP | CLI output snapshots |
| deploy-upload-leg | — | KEEP | designed injection seam, not own-code mock; outcome mappings unique |
| deploy-verify | pointer (peripheral) | KEEP | real fetchImpl against fixture CDN; deployed-pin drift sole coverage |
| cdn-deploy | — | KEEP | no spec covers CDN resolution |
| content-leg | — | KEEP | injected seam; unique |
| remote-build-cache | — | KEEP | hermetic injected-seam coverage |
| railway-deployment | — | KEEP | probe logic unique |
| storage-upload | — | KEEP | fetch stub = external boundary; retry/hint classes unique |
| storage-upload-retry | — | KEEP | unique retry ladder |
| upload-slots | — | KEEP | pure concurrency property |
| platform-deploy | — | KEEP | field-mapping/scrub rules unique |
| publish-confirmation | fastkv (peripheral block) | KEEP | designed deps-injection API, not own-code mock |
| publish-npm-gate | http-client (full) | KEEP | probe semantics beyond the spec's boolean abstraction; pinned nowhere else |
| publish-payload-schema | — | KEEP | outage regression round-trip |
| publish-pin-verification | 5 own modules | KEEP | heavy mocking but the gate has no real-stack exercise anywhere — deletion would strand it |
| release-composition | — | KEEP | incident regressions (rc.30/rc.38) the e2e doesn't enumerate |
| release-packages | — | KEEP | stages the real manifest |
| release-recommendable | — | KEEP | designed DI seam; memo/parity claims distinct from the e2e |
| release-stamp | — | KEEP | byte-level codemod cases unpinned elsewhere |
| train-input-manifest | — | KEEP | real fs input-manifest oracle |
| train-invariant | — | **LEDGERED** | release-train row's named evidence |
| train-owed-work | — | CONFIRM | sole enforcer of the CI owed-work decision; spec abstraction coarser |
| owed-work | — | CONFIRM | 2-case tag-conditionality enumeration; spec covers timing, not the sha-only rule |
| federation-train | — | KEEP | stamp-skew leg sole coverage |
| workspace-build-train | — | KEEP | only enforcer of build-train orchestration (the train integrations mock it away) |
| build-staleness | — | KEEP | staleness oracle decision logic, no model, no duplicate |
| staleness | — | KEEP | env drift alarm, sole coverage |
| changed-slots | — | KEEP | hot/cold slot classification, no model |
| version-manifest-deploy | — | KEEP | composes real manifest bodies |
| version-manifest-resolve | — | KEEP | per-digest fetch-once cache claims are the unit's own |
| version-observability | — | KEEP | split-brain classification sole coverage |
| version-only-diff | — | RETIRED | script removed 2026-12-08 (audit 102 R1): zero wiring — the shipped version-PR fast path is detect-changes.mjs's `changeset-release/` branch-name check; this row audited test quality, not wiring |
| status-dist-tag | — | KEEP | pure semver/dist-tag helpers |
| status-update-target | 6 own modules (spyOn) | CONFIRM | batch's only own-code spy user; no superseder named |
| rollback-verify | — | KEEP | refusal/dedup behaviors the integration ok-path doesn't pin |
| artifact-control | — | KEEP | client-wire pins |
| codegen-artifact-gen | — | KEEP | plugin-ui manifest gate + error wire-format unique |
| codegen-artifacts-concurrency | — | KEEP | boot-concurrency integrity unique |

### Dev / session / process

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| dev-session | — | **LEDGERED** | dev-session row's named evidence |
| dev-session-adopt | — | **LEDGERED** | real child + SupervisorLive; named via `dev-session*` glob |
| dev-session-processes | — | **LEDGERED** | process-death contract; named via glob |
| process-kill | — | **LEDGERED** | named in the ledger's dev-session row |
| acquire-block | — | **LEDGERED** | port-allocation row's kernel-behavior evidence |
| port-allocation-kernel | — | **LEDGERED** | port-allocation row's evidence |
| dev-program | 3 own modules (partial) | KEEP | sole coverage of missing-config guard + adopt-if-found glue |
| dev-command | 2 own modules (partial) | KEEP | sole coverage of the handler result shape |
| dev-host-pin-boot | 3 own modules (partial) | KEEP | `spawnRemoteHost` pin-fail paths sole coverage anywhere (block-level trim candidate only) |
| dev-adopt | — | KEEP | settle machine deliberately outside DevSession.tla's scope |
| dev-log-pipeline | — | KEEP | pure-logic plane, no duplicate |
| dev-logs-sessions | — | KEEP | real-fs log lifecycle |
| dev-preflight-probes | — | KEEP | real-fs fixture probes |
| dev-render | — | KEEP | quit escalation + unicode clipLine sole coverage |
| process-registry | — | KEEP | #1198 lock contract sole coverage; incident-named |
| handlers-processes | — | KEEP | real registry read; `bos ps` unasserted elsewhere |
| snapshot-watch-boot | — | KEEP | watch-interval decision abstracted out of SnapshotSwap.tla |
| boot-check | — | KEEP | injected-interface unit plane, chain-walk behaviors unique |
| boot-metrics | — | KEEP | real-fs writer |
| spawn-env | — | KEEP | env tier merge decision, incident pins |
| run | — | KEEP | zero mocks, real git spawns |
| dev-static-slots | — | KEEP | slot-gating decision, no duplicate |
| dev-ui-coherence | — | KEEP | real-fs fixtures (#1346) |

### Resolution / registry / config / platform

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| remote-config-resolution | fastkv (partial) | CONFIRM | walk/merge/circular behavior covered by the extends-chain integrations; wrapper legs (secrets union, nested extends) may be unique |
| config-resolved | version-manifest (full) + 3 network stubs | CONFIRM | resolved-config lifecycle duplicated 1:1 by `resolved-config-lifecycle.test.ts`; rest of file mixed |
| resolution-session | init-source (catalog-mode only) | KEEP | catalog-mode/overlay coverage unique; rest runs the designed ResolutionIo seam |
| published-config-resolution | fastkv + version-manifest (full) | KEEP | forced-remote coverage unique (but its `entryUrl` assertions assert the stub — flagged) |
| call-only-resolution | fastkv (partial) | KEEP | mock stands in for external published data; resolution logic unique |
| resolution-loudness | — | KEEP | loudness semantics only pinned here |
| registry-client-list | — | KEEP | addressing contract, injected fetch |
| registry-keys | — | KEEP | golden wire keys; `deploy-history` duplicates only the key-form slice |
| registry-pointer | — | KEEP | Nov-03 stranded-pin regression; exactly-once prefix + cache-bypass sole coverage |
| registry-resolution | — | KEEP | designed seam DI; range-grammar enumeration has no model or counterpart |
| registry-use | — | KEEP | pure section-apply logic |
| registry-wire | — | KEEP | transport-contract regression (dead-guard bug flagged separately) |
| origin-truth | — | KEEP | real TCP probes; #787-class pin unique |
| start-config-source | — | KEEP | decision table, no model |
| start-snapshot-source | — | KEEP | no own-code mock; the rung integration duplicates most but not the persist-failure/rethrow legs |
| orchestrator-runtime-config | — | KEEP | 16-line JSON-encoding pin |
| project-env | — | KEEP | env precedence sole coverage |
| client-runtime-config | — | KEEP | schema shape pin |
| fastkv-history | — | KEEP | external-service fetch stubs, not own-code |
| fastkv-published-config | — | KEEP | transport parsing contract |
| config-manifest | — | KEEP | pin atomicity invariant only enumerated here |
| config-plugin-key-validation | — | KEEP | security-boundary schema validation |
| platform-resolve | — | KEEP | seam DI; TTL/clock and grammar-rejection legs unique vs the e2e |
| platform-sync-release | — | KEEP | pin-resolution ladder unique |
| platform-manifest | — | KEEP | compat-window boundary enumeration, no model |
| platform-manifest-drift | ManifestService via Layer.succeed (DI) | KEEP | only harness that runs the real handler's drift logic |
| platform-manifest-publish | — | KEEP | boundary enumerations beyond the e2e's real-scaffold run |
| manifest-document-url | — | KEEP | #875 hashed-document patch regression at the unit seam |

### Codegen / imports / CLI plumbing

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| api-contract-gen | — | KEEP | `writeGeneratedFiles` genuinely only pinned here (the types-gen integration mocks this module harder than the unit does) |
| api-contract-resolver | — | KEEP | tagged-failure surface unique |
| dependency-dag | api-contract (network seam only) | KEEP | topological/cycle decisions have no supersession |
| capability-recipes | codegen/artifacts (side-effect seam) | KEEP | zero real-stack coverage anywhere — deletion would strand the recipes |
| plugins-ts-form | 2 side-effect seams | KEEP | handler decisions unique; plugin add/remove has zero real-stack coverage |
| plugin-add-remove | codegen/artifacts (full), save-config + descriptor/serialize (partial wraps), init-source (spyOn) | KEEP | add/remove handler + composition-delta decisions; zero real-stack coverage anywhere — a coverage hole, not a deletion |
| plugin-composition-migration | fastkv (fixture-chain data stand-in) | KEEP | #1020/#1022 cutover preservation + the --check probe, sole coverage anywhere |
| typecheck-skip-semantics | api-contract bridge | KEEP | #1336 skip semantics unpinned elsewhere |
| materializer | — | KEEP | `.env.test`, operator flags, idempotency unique |
| descriptor | — | KEEP | round-trip guards the loader suites don't pin |
| parse | — | KEEP | pure CLI parsing |
| semver | — | KEEP | pure utility |
| template-imports-resolve | — | KEEP | #1334 drift guard |
| select-workspace-targets | — | KEEP | pure selection logic |
| handlers-structure | — | KEEP | contract↔router key parity |
| import-chain | — | KEEP | designed IO seam; integrity/archive logic unit-only |
| import-classify | — | KEEP | classification matrix unit-only |
| import-from-spec | — | KEEP | 13 of ~15 cases unduplicated |
| import-routes | — | KEEP | pure extraction/delta |
| import-migrations | — | CONFIRM | reconciliation covered real by the import integrations; granular cases may escape |
| prune | — | KEEP | pruning decisions unit-only |
| prune-barrel-union | — | KEEP | union regression unique |
| prune-dated-logs | — | KEEP | retention classes unique |
| prune-runtime-node-modules | — | KEEP | image prune correctness unique |
| source-archive | — | KEEP | both train integrations stub the archive — unit-only end to end |

### DB / auth / NEAR

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| db-lockfile | — | **LEDGERED** | PGlite row's named journey-tested evidence |
| db | — | KEEP | journal-coordinate decision logic |
| database-layer | — | KEEP | real PGlite behavior |
| db-binding | — | KEEP | binding resolution sole coverage |
| db-driver-pglite-guard | — | KEEP | complements (not duplicates) the ledgered lockfile repro |
| db-driver-pglite-persistence | — | KEEP | persistence sole coverage |
| db-driver-ssl | — | KEEP | TLS matrix, no spec covers it |
| db-errors | — | KEEP | #798 unwrap logic |
| db-identity | — | KEEP | workspace identity sole coverage |
| db-reload-probe | — | KEEP | cross-workspace real-stack-in-process probe |
| db-run-migrations | — | KEEP | SQLSTATE-path characterization on a real database |
| db-services | pg (external) | KEEP | external-only mock; real child spawns; lock section extends the ledgered plane |
| db-surface | — | KEEP | export-surface hygiene |
| legacy-databases | — | KEEP | retired-setup preflight migration |
| pg-warning-filter | — | KEEP | runs the real module in real node |
| auth-login | — | KEEP | sole coverage of the `bos login` CLI client |
| auth-middleware | — | KEEP | the only coverage anywhere of requireRole/requirePermission — the ledger's "sampled until #1374" |
| auth-pglite-seed | — | KEEP | #1076 URL derivation |
| auth-remote-name | version-manifest | CONFIRM | own-code mock but no named superseder; mutation to decide |
| auth-session | — | KEEP | credential storage sole coverage |
| auth-site-client | — | KEEP | error-shape parsing |
| auth-slot-db-openers | — | KEEP | #1259 opener-collision enumeration, no spec covers it |
| near-amounts | — | KEEP | 78-digit yocto parsing |
| near-cli | execa (external) | KEEP | CLI invocation contract sole coverage |
| near-signer | near-cli (own seam) + near-kit | CONFIRM | 836 lines, sole evidence for the publish path; keychain seam may duplicate near-cli.test.ts |
| custody-signer | @outlayer/sdk (external) | KEEP | sole coverage |
| outlayer-login | — | KEEP | real subprocess |

### Composition / UI / federation

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| runtime-map | — | **LEDGERED** | route-composition row's fixture-parity evidence — the reason the anticipated class-(b) deletions did not materialize |
| composable-entry | 3 network-edge stubs | CONFIRM | `#plugins.*` cases covered by integration; `#app.auth` slot case found nowhere else |
| composition | — | KEEP | ADR 0034 stamping/skew engine real; no model covers it |
| manifest-stacking | version-manifest (full) + api-contract | KEEP | manifest-stacking behavior has zero non-unit coverage — deletion would orphan it (coverage hole flagged) |
| plugins-composition | — | KEEP | pure unit owning the ADR 0057 merge decisions |
| route-tree-composed | — | KEEP | codegen text widening, outside RouteGraph's scope |
| ui-remote | @module-federation/enhanced (external) | KEEP | external MF runtime, not own code |
| remote-entry | — | KEEP | URL/buster derivation unique |
| ui-runtime-name | — | KEEP | container-name derivation unique |
| ui-expose-surface | — | KEEP | ADR 0059 expose-surface guard |
| mf-catalog-pin | — | KEEP | #933 catalog↔lockfile exactness, only static enforcement |
| mf-integrity-fallback | — | KEEP | stale-cache fallback behavior distinct from federation-integrity |
| check-federation-compat | — | KEEP | per-remote reason logic the smoke can't unit-assert |
| service-descriptor | — | KEEP | descriptor-map contract incl. the never-spawned slot |
| consumer-ui-capabilities | — | KEEP | facade capability checking unique |
| http-cache | — | KEEP | #339 cache-cap regression |
| compose-report | — | KEEP | report pairing logic unique |
| session-ssr-intent | — | KEEP | intent decision table outside every spec's model |
| public-surface | — | KEEP | export-barrel ban guard |

### Upgrade / sync / init

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| upgrade-orchestration | 8 own modules (spyOn) | CONFIRM | exact class-(a) shape; e2e covers the install-drift leg; typed-layer and range-pin cases must stay |
| upgrade-template-sync-gating | 5 own modules (spyOn) | CONFIRM | same shape; gating decisions may be sole coverage |
| init-source-release | 5 own modules (spyOn) | CONFIRM | headline branches superseded by init.composition; escape branches may be sole coverage |
| upgrade-audit/workflow-refs | 2 own modules (spyOn, one describe) | KEEP | drift-surfacing describe has no real-stack duplicate |
| upgrade-alarm | — | KEEP | chain-head lag notice |
| upgrade-catalog-drift | — | KEEP | drift alarm real (fold-into-upgrade-migration flagged) |
| upgrade-migration | — | KEEP | real src on real temp trees |
| upgrade-audit/apply | — | KEEP | real steps on real trees |
| upgrade-audit/compose-seam | — | KEEP | real composer exercised |
| upgrade-audit/config | — | KEEP | real check |
| upgrade-audit/db-topology | — | KEEP | real check |
| upgrade-audit/i18n-seam | — | KEEP | RUNTIME-012 step |
| upgrade-audit/imports | — | KEEP | pure scan |
| upgrade-audit/port-route-guards | — | KEEP | route-guard porting, unrelated to PortBlocks.tla |
| upgrade-audit/retire-v1-shell | — | KEEP | real step |
| upgrade-audit/retire-zephyr | — | KEEP | AST edge cases |
| upgrade-audit/route-guards | — | KEEP | one sampled overlap with v1-upgrade |
| upgrade-audit/route-mounts | — | KEEP | file rehoming step |
| upgrade-audit/routes | — | KEEP | real check |
| upgrade-audit/span-edit | — | KEEP | AST-editing invariants |
| upgrade-audit/ui-seam | — | KEEP | byte-safety cases unique |
| sync-drizzle-config | — | KEEP | drizzle-config byte parity guard |
| sync-snapshot-lockfile | — | KEEP | ADR 0047 sync baseline decisions |
| init-child-deps | — | KEEP | 12-line declaration shape |
| init-composition | — | KEEP | real pure functions (no own-code mock — class (a) cannot fire) |
| init-install | execa (external) | KEEP | the e2e mocks this seam away |
| init-route-exclusions | — | KEEP | glob/tree coherence guard |
| init-ui-stamping | — | KEEP | ui-stamping decision unique |
| init-workflow-refs | — | KEEP | #1069 stamping |
| child-manifest-normalize | — | KEEP | #521 normalize logic |
| checkout-bootstrap | — | KEEP | #956/#652 remediation logic |
| install-remediation | — | KEEP | injected-fake over real classification |
| install-workspace | — | KEEP | check-mode drift |
| json-config-migration | — | KEEP | #920 migration with fail-loud aborts |

### Verification spine / infra / framework

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| verify-engine | — | **LEDGERED** | spine row 1 |
| verify-chain | — | **LEDGERED** | spine row 2 |
| manifest-signature | — | **LEDGERED** | spine row 3 |
| digest-identity | — | **LEDGERED** | spine row 4 |
| federation-integrity | — | **LEDGERED** | spine row 5 |
| boot-snapshot-schema | — | **LEDGERED** | spine row 6 |
| composition-lockfile-schema | — | **LEDGERED** | spine row 6 |
| property-seed-pin | — | **LEDGERED** | do-not-delete (ledger-row gap flagged) |
| merge-properties | — | **LEDGERED** | do-not-delete (ledger-row gap flagged) |
| composition-lockfile-boot | — | KEEP | no mocks; sole coverage of the ADR 0042 boot-side lockfile application (the schema plane is the ledgered sibling) |
| integrity | — | KEEP | streamed `maxBytes` SRI caps — spine-family, ledger-row gap flagged |
| infra | — | KEEP | real fs/process; port-state files unique |
| infra/planner | — | KEEP | real allocator; planner layer distinct from the ledgered allocator tests |
| hosting-adapter-docker | — | KEEP | real Docker daemon — itself real-stack |
| hosting-adapter-fly | — | KEEP | live-API smoke-gated |
| hosting-secrets-delivery | — | KEEP | real container env verification |
| framework-home | — | KEEP | image-ref derivation + #1256 alarm |
| framework-version | — | KEEP | rc.30 incident regression, real fs |
| pnpm-pin | — | KEEP | toolchain drift guard |
| repository-corpus | — | KEEP | real velite compile |
| legacy-terminology-ban | — | KEEP | #730 repo-wide drift gate |
| detect-changes | — | KEEP | hand-enumerated but sole coverage of CI path grouping — a `.tla` formalization candidate, not a deletion |

### Misc

| File | Mocks | Verdict | Reason |
|---|---|---|---|
| seed-config | — | CONFIRM | **byte-identical duplicate** of seed-phase.test.ts's "seed config surface" block — strongest candidate in the mutation queue — EXECUTED 2026-12-16 via plan 119 |
| merge | — | CONFIRM | hand-enumerated merge examples heavily overlapped by merge-properties laws + extends-chain; no spec yet (class (b) pending a lineage model) |
| env-sync | — | KEEP | pure fs logic at the owning layer |
| workspace | — | KEEP | real tmp workspaces; staleness/cycle semantics unique |
| workspace-catalog | — | KEEP | file-format logic |
| catalog-lockstep | — | KEEP | #650 parity drift guard |
| catalog-overrides | — | KEEP | posture reconciliation unique |
| root-template-catalog-parity | — | KEEP | #545 parity alarm |
| scaffold-root | — | KEEP | dead-end gateway incident pin |
| unknown-keys | — | KEEP | strict-key gate |
| clean | — | KEEP | destructive-boundary contract (never-touch set) |
| browser-error-feed | — | KEEP | real SSE server in-test |
| cli-error-format | — | KEEP | #522 error rendering |
| cli-exit-codes | — | KEEP | exit-code contract |
| cli-flags | — | KEEP | single-source-of-truth pin |
| seed-phase | — | KEEP | deliberately split tiers from the seed integration |
| skill-library-versions | — | KEEP | marker sync logic |
| app-descriptor-golden | — | KEEP | golden fixture of this repo's authored config |

## Next steps

1. **Mutation pass** (the issue's step 3) over the 20 CONFIRM modules — Stryker or a
   hand-rolled mutant sweep is fine; record kill rates before/after per area on the issue.
   Expected outcome from this classification: most CONFIRM files keep their unique
   assertions (KEEP); `seed-config` is the near-certain deletion; `config-resolved`'s
   lifecycle describe and `dev-host-pin-boot`'s URL block are the near-certain trims.
2. **Per-area deletion PRs** referencing this list, only for verdicts the mutation pass
   confirms — each cites its superseding artifact in the PR body.
3. **The bucket-a clusters that actually exist** live outside this tree (per
   [test-trust-audit-2026-12.md](test-trust-audit-2026-12.md) §C): `ui/src/components/version-refresh-banner.test.tsx`,
   the `host/tests/unit/snapshot-*` trio, the `plugins/auth/ui` facade happy paths, and
   `tests/ui/hydrate.test.tsx`'s schema-tautology block. Spawn those as their own per-area
   deletion PRs — they are the real payload of #1369.
4. **Ledger maintenance**: add rows for the property suites, tighten the Upgrade & sync
   row's evidence bucket, add the flagged coverage holes (plugin add/remove, capability
   recipes, manifest-stacking, source-archive) as named surfaces to promote to real-stack.
