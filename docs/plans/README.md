# Implementation Plans

Executor plans for work in this repository. This index is the queue; each plan file is
a self-contained brief. Plans are not published to the docs site — the manual is
[the book](../book/README.md) and the decisions are [the ADR ledger](../adr/README.md).

## Reading a plan

- Every plan names the commit it was written against. Re-verify its premise before
  executing it; a "re-base note" at the top says what the last check found gone.
- Status values are exactly four: `TODO`, `IN PROGRESS`, `BLOCKED` (with a one-line
  reason), `DEFERRED` (with the condition that re-enters it). A finished or abandoned
  plan does not stay in the queue — see [Closing a plan](#closing-a-plan).
- Verification uses the repository's own gates: `pnpm run typecheck`, `pnpm run lint`,
  the suites each plan names (`pnpm run test:framework` for the framework packages),
  `pnpm --filter host test` for host-touching work, and the build train
  (`pnpm run build <target>`) after touching `packages/every-plugin` or
  `packages/everything-dev`, before integration tests or CLI smoke. Regression suites
  run on in-memory PGlite through `.env.test`; there is no database to start.

## Queue

Execute in this order unless a plan's dependencies say otherwise.

| Plan | Title | Priority | Depends on | Status |
|---|---|---|---|---|
| [118](./118-framework-only-regression-scope.md) | Regression suites pin only the framework — scope cut + nightly swap (backcompat→published-chain subset, http dev→boot smoke, the four churn money tests wired into the nightly dev plane, out-of-scope specs transferred to plugins) | P1 | — | TODO (browser-spec half superseded by [ADR 0083](../adr/0083-regression-specs-pin-mechanics.md), 2026-12-17 — specs rewritten, not deleted; config/workflow steps remain) |
| [119](./119-safe-test-deletions.md) | Delete byte-identical, dead, and weaker-twin tests — executes three recorded-but-unexecuted findings from the 2026-12 unit audit | P1 | — | DONE (2026-12-16 — 6 deletions landed, suites green; item 6 skipped: two throw sites, not one shared preflight) |
| [120](./120-environment-honesty.md) | Env-overridable process registry for unit tests (stops writing the real `~/.cache` registry) + setup builds cold dists + test files type-checked | P1 | — | DONE (2026-12-16 — registry isolated via `BOS_PROCESS_REGISTRY_DIR` + first-import helper, conformance green, setup cold-build + honest message, planner import fixed; typecheck widening deferred: 680-error backlog → #1702) |
| [121](./121-same-layer-consolidations.md) | One home per same-layer guarantee — runtime-remote e2e trim, auth-client matrix fold, import-migration-chain + upgrade-catalog-drift folds (also recorded in the unit audit), hook-sync collapse, bulletin/markdown overlap | P2 | — | DONE (2026-12-16 — 5 of 6 items landed; item 3's fold skipped per STOP: the two files' fixture builders diverged (`journalFor` shapes differ), duplication stands as recorded tech debt) |
| [122](./122-renderer-free-extractions.md) | ADR 0050 extractions — logo fallback + live-stream buffer to renderer-free modules with node pins | P2 | — | DONE (2026-12-16 — both landed; buffer module follows the route-local `-` prefix convention; the audit's "receipt-id dedupe" corrected: uniqueness comes from the monotonic counter, and the node tests pin that) |
| [123](./123-maintainer-calls.md) | Decision-gated items (every-plugin error-suite shape, retire-or-keep the dead published `computeSriHashForUrl`, permission-refusal pruning, _template pedagogy) + unconditional fix of the stale auth ledger row | P2 | — | DONE (2026-12-16 — all four decisions A, executed: oRPC pins 5→1, `computeSriHashForUrl` retired via changeset with the streamed-growth pin retargeted to `verifySriForUrl`, bare-rejects samples pruned in admin-organizations/admin-users while message-pinning refusals stay, pairing documented in `_template`'s suite names; ledger row fixed unconditionally) |
| 125 | Releases and environments managed by the platform — Slice 1: shared Alchemy state, a release record, `main` → staging, production points at a release with promote/roll back in `/deploys` (the dogfood loop); Slice 2: every PR deployed, the deployment budget, scheduled promotion | P1 | #1828 (soft), #1233 (Phase 1 implements it) | IN PROGRESS (Phase 0 done 2026-12-21 — Alchemy `beta.88` + Effect `4.2.1` with the `@distilled.cloud/*` rc.24 override (#1831 carries the removal checklist), `toCodeDocument` ported to `Codegen.Module`, three error-hiding casts in the Fly adapter removed. **Phase 1 done 2026-12-22 — implements [#1233](https://github.com/everything-project/everything-dev/issues/1233)**: the shared Postgres-backed Alchemy state store, both adapters accept it, per-stage advisory locks on both racing deploy paths, secrets sealed by passphrase encryption, drift verdict recorded (loop stays — see plan). Next: reconciler-docker e2e in CI, then Phase 2. Reconciled against the [#1738](https://github.com/everything-project/everything-dev/issues/1738) managed-tier epic — feeds it, no parallel build; supersedes the withdrawn Pit Lane plan + demo) |
| [067](./067-init-starter-quality-and-scaffold-regression.md) | `bos init` starter quality — the born-healthy matrix driving the real init flow | P1 | 016 | IN PROGRESS (phases 3–5 open) |
| [068](./068-spawn-app-loop.md) | The spawn loop — reusable `bos init` spawn skill + prompt, exercised by the ejlbraem.com portfolio consumer (067 Phase 5) | P2 | 067 (Phase 5) | IN PROGRESS (spawn loop merged #1018; composition policy → ADR 0057/0058; tickets #1019–#1026 open; framework frictions ledgered in 068's rows 1–21) |
| [073](./073-host-surface-and-runtime-product-map.md) | HostSurface, federated capabilities, and runtime product map (design-first) | P1 | — | IN PROGRESS (ADR 0059 accepted via #1057; spikes 071/072 merged — #1093/#1095; mf check capability gate #1197; RuntimeControl reads the runtime map #1190; remaining: product projections + discovery/remix wizard, steps 4–5) |
| [069](./069-promote-adr-0059-host-surface-and-capabilities.md) | Promote ADR 0059 and publish the HostSurface/capability contracts | P1 | 073 | DONE (#1057) |
| [070](./070-composed-route-hook-regression.md) | Regression-test composed route hooks and settle #684 | P1 | — | DONE (verdict [074](./074-composed-route-id-verdict.md); reproduced) |
| [075](./075-align-composed-route-ids.md) | Align composed route IDs with authored file route IDs (#684) | P1 | 070 | DONE (#1072) |
| [071](./071-host-surface-document-flow-runtime-control-spike.md) | HostSurface, normal document flow, and RuntimeControl spike | P1 | 069, 070, 075 | DONE — spike merged (#1093; verdict [076](./076-host-surface-spike-verdict.md)); local layouts #1135; #1090 closed; RuntimeControl reads the runtime map (#1190). Residual: real-device verification → #1250 |
| [072](./072-root-capability-component-export-spike.md) | Root capability/component export and generated facade spike | P1 | 069 | DONE — verdict [077](./077-root-capability-component-spike-verdict.md) executed: helper productized + payload carries the core ui (#1095); preview route discarded; generic-only surface split; mf check gate #1197. Facade residual → #1249 |
| [boot-seam](./boot-seam.md) | The boot seam — stage 5, the remaining deletions | P1 | — | IN PROGRESS (ADR 0048 accepted; stages 1–4 landed) |
| [004](./004-orpc-boundary-typing.md) | oRPC boundary typing — the `as any` chain at the contract edge | P1 | — | TODO |
| [009](./009-error-taxonomy-unification.md) | Error taxonomy and `createRpcHandlerOptions` | P2 | 004 | TODO |
| [013](./013-doctor-staleness-checks.md) | Doctor staleness checks (dist + nested `node_modules`) | P1 | — | DONE — `packages/everything-dev/src/infra/staleness.ts` ships 5 probes (nested-singleton + stale-dist fail dev preflight; stale-cli-binary, tsgo-patch-drift, sibling-session warn); stale-dist reuses the mtime oracle (`mtimeStalenessOracle`/`isWorkspaceDistStale`); `bos status` gains a non-blocking staleness section; `bos typecheck` warns on sibling sessions; +350 amendment probes |
| [014](./014-init-chain-caching.md) | Init extends-chain caching | P3 | — | TODO |
| [016](./016-test-helpers.md) | Shared Effect test helpers + port 0 | P2 | — | TODO |
| [059](./059-dev-boot-timings-parallel-host.md) | Dev boot timings, development-mode plugin builds, parallel host spawn | P1 | — | DONE (2 of 4 legs + tests) — `bos dev` prints the bootstrap phase timings; the session captures per-service spawn→ready (renderer + log pipeline); dev-session tests are hermetic on an ephemeral probe port. REVERTED legs, each ticketed: the concurrent host spawn (the phase-2 barrier is load-bearing for the dev:ssr boot compose — the compose races the siblings' in-memory builds and /health never reaches ready) and the `NODE_ENV=development` spawn default (changes the children's SSR container path; also a proven no-op for bundle mode — see #1077) |
| [060](./060-host-side-dev-reload-watch.md) | Host-side dev reload — the host-mediated `/api/*` remainder | P1 | 059 | CLOSED — done-elsewhere (#942/#968, ADR 0051, issue #641); the boot-frozen `api`/`auth` remainder lives in issue #1032 |
| [062](./062-single-runtime-dev-design.md) | Single-runtime dev (design-first) | P2 | 059, #1032 | DONE — design ratified (staged: shells → host paths), doc at [single-runtime-dev-design.md](./single-runtime-dev-design.md); successor = [069](./069-single-runtime-dev-implementation.md) |
| [069](./069-single-runtime-dev-implementation.md) | Single-runtime dev implementation — shells (phase 1) → host paths (phase 2) | P1 | #1086 merged, #1087 | DONE — phase 1 merged (#1101: `BOS_DEV_SHELL` shells, serve-side initialize 0); phase 2 merged (#1110: `BOS_DEV_HOST_PATHS` host paths, builder units, dev topology = production topology). #1087 carries the concurrent-spawn re-attempt design |
| [066](./066-effect-sql-db-layer-migration.md) | Migrate the DB connection layer to `effect/unstable/sql` — go/no-go spike owed | P3 | — | TODO |
| [065](./065-prototype-redact.md) | TanStack Redact on the CSR default path (spike) | P3 | — | TODO |
| [032](./032-sandbox-orchestrator-spike.md) | Sandbox orchestrator + gateway (spike) | P2 | — | DEFERRED (#922 — re-entered as [078](./078-silo-fly-spike.md) with alchemy vocabulary) |
| [078](./078-silo-fly-spike.md) | Silo fly spike — tenant stages on Fly Machines + the #1046 binding slice | P1 | — | IN PROGRESS (#1206 merged; remaining done-criteria: the measured morning-run numbers + the verdict row) |
| [079](./079-deployment-plane.md) | The deployment plane — `plugins/deployments` (the hosting concept designed out of the api shell) | P1 | #1206 | DONE — shipped via #1222 + #1234; the reconciler-loop migration is deferred (#1244), state store rides #1233, deeper api-slimming deferred |
| [063](./063-prototype-import-map-plane.md) | Import-map browser composition plane (prototype) | P2 | — | DEFERRED (#922 — rides 064's eventual call) |
| [064](./064-prototype-tanstack-start-host.md) | TanStack Start as host (prototype) | P2 | — | DEFERRED (#922 — re-enters when a real host limitation bites) |
| [079](./079-manifest-resolution-v2.md) | Manifest resolution v2 — caret-tolerant pins + per-dep compat windows (#586) | P2 | #585 (landed) | DONE (phases 1–2 via #1199/#1202, 3–4 via PR) — `^`/`~` pins resolve to the highest published, floor-clearing release; `bos upgrade --check` is range-shaped (behind = newer valid target vs installed); ADR 0034 amended (no-ranges invariant superseded), publishing chapter records line-tracking |
| [080](./080-tenant-loop.md) | The tenant loop — one prompt: init → compose → change → deploy → share (extends 068; north star for the composition sprint) | P1 | 068, ADR 0057/0058 | IN PROGRESS (composition sprint #1019–#1026 is the first turn) |
| [081](./081-component-composition-consolidation.md) | Component composition consolidation — complete the `./components` barrel, build the `@/ui` typed facade, migrate plugin UIs off their byte-identical copies | P2 | — | TODO |
| [082](./082-composition-observability.md) | Composition observability — the window (`everything-dev/ui/host-surface`), the inspector (`everything-dev/ui/inspect` + the `/runtime-map` route), `bos compose`, authored `requires`, upstream ledger | P2 | — | phase 0+1 landed; phases 2–5 TODO — tracking #1235 |
| [083](./083-multi-share-scope-trust-domains.md) | Multi-share-scope trust domains — layered remotes (mf#5279) vs the one-scope invariant (design-first spike) | P2 | — | TODO |
| [084](./084-registry-discovery-address.md) | Discovery lists the namespace-wide FastKV address — third-party apps become visible (audit 2026-12-03) · #1283 | P1 | — | DONE — the discovery scan lists one-segment namespace-wide (`network:` explicit on ref-less primitive listings); live probe confirms third-party predecessors |
| [085](./085-relay-guard.md) | ~~The registry relay validates delegates — receiver whitelist, gas and deposit caps (audit 2026-12-03) · #1284~~ SUPERSEDED — the relay now forwards to the auth relayer ([#1284 comment](https://github.com/everything-project/everything-dev/issues/1284)) | P1 | — | SUPERSEDED |
| [086](./086-custody-credential-gate.md) | Custody credential endpoints refuse API-key sessions without the custody permission (audit 2026-12-03) · #1285 | P1 | — | DONE — `/custody/register` + `/custody/credential` verify `x-api-key` requests against `{ custody: ["read"] }` via `dispatchAuthEndpoint`→`verifyApiKey` (cookies unchanged); characterization test proves the old deploy-key exchange returned the key |
| [087](./087-smoke-docker-skip.md) | The smoke gate skips loudly when docker is absent instead of rolling back a good publish (audit 2026-12-03) · #1286 | P1 | — | DONE — smoke plans a loud skip when the docker probe fails for any tier; `--require-smoke` aborts pre-publish so CI can demand the gate |
| [088](./088-headless-custody.md) | Headless custody — env-var credential ingestion (build) + machine-mintable issuance (design spike) · #1287 | P1 | 086 | TODO |
| [089](./089-discovery-index.md) | Index-driven discovery — `index/` key family written in the publish batch, scan as fallback · #1288 | P2 | 084, 090 (recommended) | DONE — `index/` family + train-batch write; plugin index-first with zero-entry fallback, resolve fan-out capped at 8; ADR 0066; mixed window + backfill recorded in the ADR |
| [090](./090-registry-layer-consolidation.md) | Registry-layer consolidation — one ref parser, pointer.ts through keys.ts, misplaced module moves, metadata-key collision · #1289 | P2 | — | DONE — `parseBosRef` delegates to `parseRuntimeRef`; pointer plane derives through `keyPathOf` (golden ≡ tests); `appMetadata`/`meta.json` kind with legacy-key read fallback; module moved to `services/release/`; drizzle vestige dropped. Deferred: the walker merge (one `walkExtendsChain` core) — needs characterization tests of its own |
| [091](./091-alchemy-ai-agent-loop.md) | ~~The agent loop substrate — Alchemy AI as the hosted runtime for the tenant loop (design-first spike; alchemy 2.0.0-beta.88 `@alchemy.run/ai`)~~ SUPERSEDED — the harness owns the loop; the platform ships no agent loop ([#1437](https://github.com/everything-project/everything-dev/issues/1437), [ADR 0073](../adr/0073-agent-surface-positioning.md)). Finding kept: the loop ran entirely over `/api/mcp` with a per-session scoped key ([#1310](https://github.com/everything-project/everything-dev/pull/1310)) — evidence the agent surface is sufficient | P1 | 080 | SUPERSEDED |
| [092](./092-agent-loop-sandbox-workspace.md) | ~~The sandbox workspace — sessions that run `bos init` (provider seam + Docker provider implementation; stacked on 091's PR #1311)~~ SUPERSEDED with 091 — the harness owns the loop and brings its own workspace ([#1437](https://github.com/everything-project/everything-dev/issues/1437), [ADR 0073](../adr/0073-agent-surface-positioning.md)); the sandbox-workspace leg landed on [#1311](https://github.com/everything-project/everything-dev/pull/1311) and is superseded with it | P1 | 091 | SUPERSEDED |
| [093](./093-generated-artifacts-tell-the-truth.md) | Generated artifacts tell the truth — authoring-surface stub emission keyed on workspace presence; `bos typecheck` fails loud on zero-checked · #1336 | P1 | — | DONE — merged [#1358](https://github.com/everything-project/everything-dev/pull/1358) (1f5ac8d8; 23 checks green, review passed with no findings; `authoringUiTargets` presence-keyed emission + zero-checked typecheck error) |
| [094](./094-dev-session-preflight.md) | `bos dev` preflight — framework packages, plugin scripts, secrets, shared singletons probed before spawn; kernel-trusted ports · #1344 #1337 | P1 | 095 (SSR probe ordering) | IN PROGRESS (PR [#1366](https://github.com/everything-project/everything-dev/pull/1366) — implemented by the reviewer after executor runs exhausted the provider quota; executor's landed commits audited and kept, probe resolver's Node self-reference bug fixed, tests green) |
| [095](./095-ssr-waits-correspond-to-builds.md) | SSR waits correspond to builds — per-source intent, no orphan 120s waits · #1345 #1350 | P1 | — | DONE — merged [#1361](https://github.com/everything-project/everything-dev/pull/1361) (126a92af; repro executed — the `--ssr` mystery was rc.46's retired ambient `BOS_SSR` wire; per-source intent + wait⟺build gate; #1350 verified-current with a pinning test) |
| [096](./096-authored-writes-validate-themselves.md) | Authored writes validate themselves — resolution refuses silent drops; plugin add re-resolves, registers workspace, surfaces secrets as manifest metadata; init stamps `ui.path` · #1333 #1337 | P1 | — | DONE — merged [#1362](https://github.com/everything-project/everything-dev/pull/1362) (c996fdc3; CI 13/13; refinement: authored-declared unresolvable entries warn-per-entry and keep the declaration (ADR 0057), hard refusal lives in the plugin-add write gate) |
| [097](./097-release-coherence.md) | Release coherence — one recommendable-release check; status never recommends an uncomposable release; `init --source` refuses skew · #1349 #1332 | P1 | — | IN PROGRESS (PR [#1359](https://github.com/everything-project/everything-dev/pull/1359) — review passed; STOP-1 remedy: behind-gating + 60s memo, zero registry reads when current) |
| [098](./098-browser-loop.md) | The loop closes — dev-plane singleton coherence (#1346) + browser error reports into `bos dev` over the composition-events bus (#1347) | P2 | 095 | IN PROGRESS (PR [#1363](https://github.com/everything-project/everything-dev/pull/1363) — review passed, stacked on #1361; A1 repro flagged unconfirmed-mechanism, B4 headless route check deferred; host-owned head-seam injection covers remote core UIs) |
| [099](./099-template-born-green.md) | Template born-green — child branding from runtime config, portable `_template`, no optional-route Links, born-green + imports-resolve guards · #1338 #1339 #1334 | P1 | — | DONE — merged [#1357](https://github.com/everything-project/everything-dev/pull/1357) (f29e82c3; 23 checks green incl. review fixes: stub-gate path join, orphaned brand assets removed; footer org-link removal is the recorded product decision) |
| [100](./100-depollution-sweep.md) | De-pollution sweep — `release:` vocabulary in strings+skills, finish the `plugin.dev.ts` retirement, docs teach `bos init` + the two shapes + notice decode; #1315 deferred (condition unmet) · #1340 #1351 #1348 | P2 | — | DONE — merged [#1360](https://github.com/everything-project/everything-dev/pull/1360) (cacfbd9c; grep gates independently verified; #1315 re-entry: when the release carrying #1314 has shipped a full cycle, simplify `LOGIN_PATH_MARKER` to `to="/login"` only) |
| [101](./101-effect-ui-readiness.md) | Effect UI readiness — the renderer evaluation, its residuals (pure-logic extraction, client error taxonomy, dead-dependency sweep), and the swap trigger; durable replacement for the lost `.scratch` ledger | P3 | ADR 0050 | DEFERRED (residuals independently pickable; the renderer evaluation reopened 2026-12-08 as exploratory #1421–#1424 — `@effect/ui` is snapshot-only by design and `@effect/ui-native` is the mobile path; no migration proceeds on that map's authority) |
| [103](./103-shallow-mechanisms.md) | Shallow mechanisms — the dual-switch / env-permission audit (dual-switch merges, env-permission deepens, zero-setter removals); supersedes plan 102's K1/K2 verdicts | P2 | — | TODO — findings report; PR sequencing inside |
| [104](./104-baseline-report-1105.md) | Baseline report — the #1105 phase-2 measured tables vs plan 062's baseline (dev boot anatomy cold/warm, start boot, build times, fleet 61 vs ≤26 bar, double-init) | P2 | — | DONE — report; feeds #1105 phase 3 |
| [105](./105-services-phase-static-slot-ab.md) | Decide the dev services phase — the static-slot A/B with honest readiness (#1105 lead: the services waterfall owns 73–77% of warm boot; spawn is parallel, per-unit spawn→ready spreads 4.3–11.9s) | P1 | — | TODO |
| [106](./106-dev-loop-clock-and-reload-anatomy.md) | De-quantize the churn clock (2s → 200ms) and attribute the post-#1170 adopt handoff — reload timing + rebuild→serving decomposition (#1105 lead: ~2s of the 3.4s loop) | P1 | — | TODO |
| [107](./107-migrate-on-boot-hash-gate.md) | Measure migrate-on-boot, then gate the no-op run on journal completeness — timing line first, then skip the locked transaction when the journal holds the full local set (#1105 lead: migrate-on-boot per adopt reload) | P2 | 106 (soft) | TODO |
| [108](./108-byo-agent.md) | Bring your own agent — the harness-owned loop: the personal-website journey on the stage plane; the stalled-promotion guards (#1460/#1461/#1465), the front door (#1441, #1462), headless economics (#1287, #1464, #1252) | P1 | — | TODO |
| [109](./109-slim-stack.md) | The slim stack — the current graph, the feedback loops, and the delta to the target invariants; the serving-plane gaps become tickets #1480/#1481/#1482 | P1 | — | TODO |
| [109](./109-prompt-to-app-path.md) | The prompt→app path — agent-entry slimming (Intent pull model, one-page child contract, scratch-dir convention), custody-first headless publish, auto-funded custody design spike, and the entry-context A/B · #1452–#1456 | P1 | 088 (WS3), WS1+WS2 (WS5) | TODO |
| [111](./111-one-verdict-one-wire.md) | One verdict, one wire — the serving-plane sensors reshaped ([ADR 0074](../adr/0074-one-verdict-one-wire.md)): verdict-as-a-service, the composition-events write half, the thin watchdog · #1481/#1482 | P1 | 109 P1 (#1480 landed, #1449 landed) | TODO |
| [110](./110-building-blocks-split.md) | The building-blocks split — `every-remote`, `every-plugin`, `everything-dev`, one runtime ([ADR 0072](../adr/0072-building-blocks-three-packages.md)) | P2 | 109 (P2) | TODO |
| [113](./113-schema-artifacts.md) | Schema artifacts — publish, compose and pin data types: closed documents in a `types/` family, `extends`-layered declarations, lockfile pins, build-time codegen (candidate b, chosen on #1440) | P2 | 110 (homes); #348 (L3) | TODO — #1440 chose candidate b and decided D1–D4 |
| [112](./112-train-legs-as-effect-services.md) | The deploy train as two deep modules — `PublishService` + `DeployService` (issue #1469): the declarative leg pipelines, the `TrainReason` error sum, one poll engine + TestClock, the render split, the #1495 leg seam · #1469 | P1 | — | IN PROGRESS — L1/L2/L3.1/L3.2/L4/L5/L6.1 + the vocabulary sweep merged (#1541–#1556, #1572/#1573); #1495 implemented against the landed seam (#1562/#1567); remaining: L6.2 (preflight/smoke/delegate-signer + the data-driven formatters), the terminal-tx resubmit |
| [114](./114-always-running-gates-see-the-ui-entry.md) | The always-running gates see the ui entry — the deploy smoke asserts the compose payload's core ui remote, the per-PR compose specs assert it too, and the version wire's fields are pinned (2026-12-15 journey audit T1–T3) | P1 | — | DONE — [#1600](https://github.com/everything-project/everything-dev/pull/1600) |
| [115](./115-stage-tier-honest.md) | The stage tier is honest — the health gates read the /health body, stage failures carry cause + kind + next action, non-TTY destroys require consent (audit S1/S3/T4) | P1 | — | DONE — [#1601](https://github.com/everything-project/everything-dev/pull/1601) |
| [116](./116-briefs-stop-lying.md) | The briefs stop lying — the child ships its setup script, the MCP endpoints resolve to the host origin, retired commands and the process-model note are corrected, `bos stage deploy` + custody enter the briefs, the prompt builders single-source · #1593 #1594 #1595 #1596 | P1 | — | DONE — [#1602](https://github.com/everything-project/everything-dev/pull/1602) (P1 adapted: the `pnpm run setup` line was already healed to `bos install` on main in #1592 — the plan's drift guard now pins every quick command against the CLI registry) |
| [117](./117-verdict-tells-the-truth.md) | The verdict tells the truth — an integrity failure is a representable watch outcome, the verdict reads the host's own /health, the watchdog exits nonzero on replacement-due and host-degraded (audit S4/F1/F4; settles the plan-111 L3.1 drift) | P1 | — | DONE — [#1603](https://github.com/everything-project/everything-dev/pull/1603) (stacked on #1600) |
| [126](./126-oci-artifacts-spike.md) | OCI artifacts for source and bundles — the storage standard spike (epic #1738 ticket 17): three families as OCI artifacts, digests vs SRI alignment, read/write/boot measurements, GO verdict · #1755 | P1 | — | DONE (2026-12-28 — verdict GO on the local evidence + in-repo GHCR touchpoints; GHCR push/pull confirmation leg rides ticket 18's first migration push; spine observation filed as #1938; prototype at [prototypes/oci-artifacts](./prototypes/oci-artifacts/)) |
| [127](./127-external-feedback-managed-tier-review.md) | External feedback review of the managed-tier direction (2026-12-31) — what the ledger already owns (ADR 0079 covers most of the proposal), the adopted ideas (lineage reverse-dependency index, release channels, credit ledger, public alchemy resource, cold-start budget) and the evidence-backed rejections (remote-host bootstrap vs #1598; in-process backend hot swap) | P3 | — | TODO (pointer-only; adopted items graduate through their owning ADRs) |

Dependency notes:

- **109's workstreams sequence independently** — WS1/WS2 (entry slimming) are
  parallel-safe builds; WS3 (custody-first) rides 088 phase 1 (#1287); WS4 is
  a standalone design spike; WS5's A/B needs WS1+WS2 merged to have an arm B.
  Its convention surface is the child scratch dir plus the entry-skill
  checkpoint line — nothing auto-reads it. Sibling of [108](./108-byo-agent.md):
  that plan owns the journey and its economics; 109 owns the agent's entry
  context and its measurement.

- **105 / 106 are independent** — different planes (boot vs edit→serving
  loop); run in either order.
- **107 reads 106's reload attribution** — the gate's adopt-path after-number
  is plan 106's reload log line; boot-side numbers are self-sufficient, so
  107 may start its measurement steps before 106 lands.
- **105's verdict gates a follow-up** — if the static topology wins the A/B,
  the default flip (descriptor default + ADR amendment) is its own plan;
  107's double-init numbers should be re-recorded after any topology flip.

- **059 before 060 and 062** — 059's timings are the baseline 060 reports against and
  062's acceptance bar is measured with. (059 landed 2026-11-29; the printed
  timings are the measurement surface for 062's before/after.)
- **016 before 067** — 067's fixture consumes the helper convention 016 defines.
- **004 before 009** — both reshape the same contract-edge code.
- **032's provisioner premise is gone** — its own prerequisite STOP fired; the
  re-entry is [078](./078-silo-fly-spike.md), which uses the hosting-adapter
  seam instead.
- **069/070/075 before 071/072** — the spikes implement ADR 0059's contract on top of
  the accepted ADR and the aligned composed route IDs.
- **071 and 072 may run in parallel** — they prove independent halves of ADR 0059;
  neither lands implementation code without its recorded verdict.
- **084 → 086 → 087 are the registry-audit security floor (2026-12-03)** —
  independent of each other; 084 first because nothing scale-related is
  observable until third-party apps are discoverable. 085 (the relay guard) was
  superseded by the auth-relayer forwarding direction on #1284.
- **086 before 088** — 086 introduces the `custody: ["read"]` permission
  vocabulary 088's phase-2 issuance design mints deliberately.
- **090 before 089** — both touch `keys.ts`; the typed-key consolidation lands
  before the new `index/` family so the family is derived, not hand-built.
- **089 depends on 084** — the index listing must target the corrected
  namespace-wide address.
- **091's substrate spike is superseded** ([#1437](https://github.com/everything-project/everything-dev/issues/1437), [ADR 0073](../adr/0073-agent-surface-positioning.md)) — the harness owns the loop; the platform ships no agent loop and `plugins/agent-loop` is removed. 080's one-prompt contract is unchanged — its loop runs harness-side, and [108](./108-byo-agent.md) owns the journey. The finding is kept: 091's loop ran entirely over `/api/mcp` with a per-session scoped key ([#1310](https://github.com/everything-project/everything-dev/pull/1310)), evidence the agent surface is sufficient.

Journey-audit plans (2026-12-15, findings vetted against `d3932d21`; the
prompt→app journey's reliability, observability, and briefs):

- **114 before 115 on `smoke.ts`** — both touch the smoke gate; 114's
  surface-phase assertion and 115's health-leg body check are independent
  hunks, but land in that order to keep rebases trivial. 114 and 116 are
  fully parallel-safe; 115 and 116 are parallel-safe.
- **117 rebases over 114** if both are in flight — 117 widens the
  verdict/status unions and 114 adds the info-wire exit-code test the widened
  statuses flow through.
- **118 is independent** but deliberate sequencing with plan 112's L6.2
  (preflight as an Effect service) is required — 118 pins the npm-gate
  invariant as tests so the rewrite cannot silently drop it; land 118 first.
- **116 feeds #1462** — its single-source prompt builders
  (`everything-dev/ui/agent-handoff`) are the module the `/start` route's
  constant should compose from; build #1462 on top of it, not beside it.
- The audit's evidence for the supervisor-blind self-replacement (S2) was
  posted on [#1480](https://github.com/everything-project/everything-dev/issues/1480),
  which owns the replacement path — it is not a separate plan.

### #1105 phase-3 lead verdicts (spawn gate, 2026-12-08)

Ran before drafting plans 105–107: each lead was verified against latest main
and the merged-PR window, per [the spawn gate](../agents/issue-tracker.md).

- **Production-mode watcher bundles (#1077): LANDED — no plan.** PR #1091
  (2026-11-30) passes `--mode development` on every dev watch spawn:
  the every-plugin serve (`packages/every-plugin/src/dev/serve.ts:172-173`),
  the supervisor's builder units
  (`service-descriptor.ts:277`, `session.ts:480`), and the host-path
  watchers. #1105's table row is stale.
- **Settle→build-done signal (#1103): LANDED — no plan.** PR #1170
  (2026-12-01) arms the adopt from the builders' `dist/dev-generation.json`
  ready marker (`every-plugin/dev-generation` contract, from #1109);
  the 3s settle window is now the fallback for slots without a marker.
  The dev-loop lead was re-aimed into plan 106 (the post-#1170 remainder:
  clock quantization + reload attribution). #1105's table row is stale.
- **rspack persistent cache: already default-on in development-mode builds**
  (#677's `node_modules/.cache` observation); the stale-cache failure mode
  after dependency upgrades is surfaced with its remedy in the SharedIdentity
  refusal's dev hint (`packages/every-plugin/src/runtime/services/shared-identity.ts:58-61`).
  Automatic cache invalidation on shared-dep changes is deferred — pick it up
  only if a stale-cache incident recurs.

Launch-readiness plans (2026-12-04, from the rc.46/rc.47 dogfooding cluster
#1332–#1351; execute in numeric order unless a note says otherwise):

- **095 before 094** — 094's SSR-intent probe reports against the invariant 095
  establishes; landing 094 first leaves a probe that must be rewritten.
- **095 before 098** — the #1346 repro rides the same child shape (remote core ui +
  local folder-form plugin UI); without 095 the repro is confounded by the 120s hang.
- **093 before 099's born-green gate** — the gate's types-gen idempotence assertion is
  only meaningful once 093's authoring pass exists; both are safe to develop in
  parallel, merge 093 first.
- **096 reduces one trigger of 093** (a stamped `ui.path` makes ui resolve local), but
  neither depends on the other; 093's authoring pass remains the safety net for
  hand-authored configs after 096.
- **The campaign's rule** (the review lens for every PR in this set): tooling never
  quietly skips, silently drops, or lies — every write re-resolves, every wait
  corresponds to a build, every skip names its reason, every recommendation is
  composable.

## Considered and deferred (launch-readiness audit, 2026-12-04)

Deliberately not planned in the 093–100 campaign; pick up as separate plans/issues:

- **#1353 (upload as a contract plugin)** — design-first: removes the framework's
  last app-inlined special case, but needs an ADR-level composition decision; not a
  launch-gate item.
- **#1119 (published-config write path)** — eliminates the authored-hand-edit drift
  surface; real design work in the FastKV publish plane, deferred past launch.
- **#1035 / #348 (per-unit authored descriptor + api/ folder form)** — natural
  plugin-authoring ergonomics; design work following ADR 0022's two-roots model.
- **#1256 (single-source framework-home identity)** — the release record should stamp
  framework identity; worth doing before the next repo move, not before launch.
- **#1282 (`bos start` semantics + stale-dist guard)** — real but rarer path; the
  staleness probes from plan 013 partially cover it.
- **#1315 (`pluginPath` transitional regex)** — removal condition not yet met
  (#1314's changeset is still pending; no release carries it). Re-entry recorded in
  plan 100.
- **Rejected for this campaign**: regex-parsing plugin source for secret names
  (build metadata via `plugin.manifest.json` is the single source of truth instead);
  relaxing `slot()`'s pathless-entry drop (stamping authoring intent is correct);
  a generated-file ownership registry (one writer per file set today — verified;
  revisit only when a second writer appears).

## Considered and deferred (journey audit, 2026-12-15)

Vetted findings from the prompt→app journey audit deliberately not planned;
pick up as issues/plans when their trigger lands:

- **Per-route client-event entries dropped on the version wire** (host
  computes `entries` per type/route/signature; `program.ts` returns counters
  only) — S; fold into the #1482 beacon/version-wire work.
- **Incident-mode caps undelivered** (ADR 0074 §3 decides verdict-aware
  sampling caps; `MAX_PER_TYPE_PER_SESSION = 3` is a fixed constant) — M;
  plan 111's remaining TODO owns it.
- **The composition-map console re-derives its own drift predicate**
  (`inspect.tsx:56-64` compares digests locally instead of rendering the
  materialized verdict — the copy-and-drift ADR 0074 forbids) — S; land after
  117's union widening so the console renders the new statuses too.
- **The deploys console is provenance-only** (no promote/adoption verdict
  persisted anywhere user-visible) — M; needs the design decision of where a
  train verdict persists (on-chain record vs probe record) before building.
- **No tenant/domain attribution on shared-host client-event counters** — M,
  MED confidence; single-composition deployments (the dominant case) are
  unaffected.
- **Dev-session logs are heuristic-classified prose without correlation ids**
  (the one-tail file works; this is quality-of-life) — M.
- **`PublishContext` declares six members the pipeline never assigns**
  (hidden by an `as unknown as` cast) — S; sweep during plan 112's L6.2
  rewrite of the walk.
- **`"held"` classified unhealthy + the outer catch labeling every late
  publish failure `_tag: "sign"`** — S each; publish-polish after 115/118.
- **`stageList` network failure dies as a defect** (`Effect.promise` instead
  of the handler's error shape) — S; folds into 115's handler family on the
  next touch.
- **The Fly hosting adapter has zero hermetic coverage** (suite skipped
  without live credentials) — M; the docker-test fake-endpoint pattern is
  proven; land with the next `fly.ts` touch (115 counts).
- **Three error idioms in the publish walk** (throw-channel pipeline vs
  Effect-native wrappers vs bare-string preflight) — L; plan 112's
  Effect-service rewrite is the vehicle, not a standalone plan.
- **The journey measurement ledger (plan 109 WS5)** — no per-journey outcome
  instrumentation exists (only the weekly synthetic CI probe); a design spike
  under plan 109, respecting the inform-don't-manage invariant.

## Considered and rejected (journey audit, 2026-12-15)

- **Auto-destroy of stage resources on deploy failure** — the safer contract
  is the hint (115) plus an opt-in flag decided later; auto-teardown can
  delete a stage that was about to go healthy (blue/green warmup).
- **Reading the smoke hydration's non-signature `pageerror`s as failures**
  (audit T5/R10) — deferred: failing on any console error trips benign
  warnings and needs an allowlist design; T1/T2's structural assertions close
  the incident class first.
- **Extending the host-degraded arm to a per-plugin status breakdown** — the
  compact summary (117) satisfies "the verdict reads /health"; per-plugin
  detail belongs to the runtime map's own surface, not the verdict.

## Direction

[`target-state/README.md`](./target-state/README.md) holds the longer view: the
primitives inventory, the default path, what is recorded but not built, and the open
questions that used to live in the wayfinder tickets.

## Open residuals

Work that outlived its plan and has no plan file. Pick these up as issues.

- **Proposals plugin suite** — red on `main` (an owner-visibility expectation) and
  skipped by `ci.yml`; decide the visibility rule, then fix the suite or the code.
- **Compat wiring, smoke half** (from the release-manifest work) — the smoke gate does
  not yet check the full platform-manifest compatibility contract.
- **Reusable workflow wrappers** (from the workflow-hardening work) — the child
  templates reference `@main`; move them to versioned refs.
- **Test-audit aggressive cuts** — the judgment-call deletions were left open on
  purpose.
- **Core `ui` tenant override** — plan 026 recorded a user decision (2026-09-18) to
  retire it, but the host still honours `ui` overrides
  (`host/src/services/tenant-runtime.ts`) and [the book](../book/12-tenancy-and-direction.md)
  documents them as supported. Remove the override or strike the decision.

## Recorded here, nowhere else

Decisions that were lifted out of retired plans so they are not lost.

- **Bundle paths stay account-addressed** — `bundles/<account>/<gateway>/<workspace>/`.
  Organization and team live in the credential, never in the path: an org id is
  platform-local, and embedding it breaks cross-platform addressability.
- **A child cold-starts on the parent's storage** — a child initialized through the
  platform publishes to the platform's bucket and loads cross-origin (SRI is
  origin-independent). Standing up its own storage is a migration: the next publish
  rewrites the bundle URLs; no protocol change.
- **Platform-side grants are the interim ACL** — DAO membership checks are the recorded
  end state for tenant ownership.
- **Vitest pool tuning was measured and rejected** — the default forks are already fast
  enough; do not revisit without new numbers.
- **`packages/everything-dev/src/descriptor/resolve.ts`** has no in-repo consumer of
  part of its public surface; it stays until published child repos are checked for
  imports from `everything-dev/descriptor`.
- **Version comparisons import from `packages/everything-dev/src/utils/semver.ts`** —
  the one rc-aware comparator; never hand-roll a semver check.

## Prototype conventions

A plan may create a runnable prototype under `docs/plans/prototypes/<name>/`: one
workspace per bundle, each with its own `package.json` and `tsconfig.json`, TypeScript
5 pinned locally, outside the root pnpm workspace. Prototype trees are exempt from the
repository's TypeScript and lint gates and are never published.

## Closing a plan

When a plan is done, superseded or abandoned:

1. Move every durable decision into an ADR (append a dated section) or a book chapter.
2. Add one row to **Retired** below — the row is the record: what the plan set out to
   do, how it ended, where the decision now lives.
3. Delete the plan file. git keeps the text:
   `git log --diff-filter=D --name-only --oneline -- docs/plans/`, then
   `git show <sha>^:<path>`.

## Retired

Retired on 2026-11-28 unless a row says otherwise. "Lives in" names where the durable
decision is; everything else is history.

| Plans | What they were | Lives in |
|---|---|---|
| `ssr-pin`, 078 | SSR as a composition pin (retired 2026-12-02) — the design (collapse the four-plane SSR gate into pin presence, ratified 2026-12-01) and its implementation (measure → pin gate → always-emit → the flip #472 → tenant collapse); all phases merged (#1204/#1211/#1221/#1226/#1227) | [ADR 0063](../adr/0063-ssr-composition-pin.md); phase-0 re-baseline bench numbers are in the deleted files — `git show 5f8548ae:docs/plans/078-ssr-composition-pin-implementation.md` |
| 001, 002, 015, 021, 023 | buildScoped helper; effect-bridge dedupe; orchestrator characterization; landing the PR train; typed mount contract | `packages/every-plugin/src/effect-helpers.ts`; ADR 0007, 0008, 0048; `packages/everything-dev/tests/unit/dev-session-processes.test.ts` |
| 003, 006, 007, 010, 011, 012, 039, 040, 041, 042 (watcher kill), 061 | SRI fetch hook; stale-surface purge; auth-middleware consolidation; shared-deps unification; CLI help; sync codemod (moot); security hardening; verification and speed; CLI hygiene; watcher kill escalation; `bos verify` | ADR 0036, 0046; `packages/everything-dev/src/api/auth-middleware.ts`, `packages/everything-dev/src/cli/main.ts`; `packages/every-plugin/src/dev/kill.ts`; the package CHANGELOGs |
| 005, 022, 038 | UI cast fixes; framework UI client factories; env and port truth | ADR 0006, 0012; `packages/everything-dev/tests/unit/origin-truth.test.ts` |
| 008, 017, 027, 036, 037, 043 | migrate consolidation; database layer in everything-dev; DB receipt; port leases; dev-session stabilization; image-native artifacts | ADR 0011, 0012, 0019, 0020, 0021, 0033, 0045, 0048 |
| 024, 025, 026, 033, 034 | the manifest-composition rework (auth UI carve-out, landing carve-out, shell into host, prototype, rework) | ADR 0007 (appendix), 0008 (appendix) |
| 028 | the `App()` descriptor | ADR 0005, 0022 |
| 020 | minimal scaffold as the default `bos init` path — shipped in a different shape | `packages/everything-dev/src/services/scaffold/init-flow.ts` |
| 029 | platform CDN for no-account deploys — shipped, then replaced | ADR 0015, 0020 |
| 030, 035, 042 (spreadability) | deploy orchestration page; derived OpenAPI mounts; spreadability primitives — premises gone | the deploy UX shipped as `/deploys` and the `hosting/*` routes (ADR 0035); spreadability's four decisions are above |
| 031 | resource provisioner seam — its docker-era premise is gone | ADR 0038 |
| 044–048 | wallet invitations, workspace synchronization, team access policy (PR #136) | the auth plugin and `ui/src/lib/` |
| 049–052, 056 | workflow hardening (PR #316); the three test audits; regression-suite tuning | `.github/workflows/`; [the testing doctrine](../agents/testing.md) |
| 053 | config-declared permissions | ADR 0028 |
| 054 | the platform release manifest | ADR 0034 |
| 055 | deploy developer experience — reconciler, `bos secrets`, zero-config databases | the CHANGELOG; ADR 0038, 0051 |
| 057, 058 | semver comparator unification; toolchain lockstep guards | `packages/everything-dev/src/utils/semver.ts`; `.github/renovate.json` |
| `beta-v2/`, `wayfinder/` | the v2 platform architecture and its decision map (grafting, `app.ts`, `Context.Tag`, `modules/` keys — all superseded) | ADR 0001, 0005, 0007, 0008, 0017, 0027, 0040; [the book](../book/12-tenancy-and-direction.md); the open questions are in [target state](./target-state/README.md) |
| `v1-current/`, `extensions/`, `infra/`, `notes/`, `offline/` | DB/auth absorption design; browser-executed plugins; TOML infra; an Alchemy evaluation; offline shell and sync queue — unimplemented or stale | ADR 0033, 0038; [target state](./target-state/README.md) |
| `deploy-agents-rebuild/` | deploy consolidation (tickets 01–05, shipped as the single train) and a vendored agents control plane (06–15, paused: hosted-first) | `.github/workflows/deploy.yml`; `plugins/agent-connect`; [target state](./target-state/README.md) |
| `prototypes/` | runnable grafting, tenant-override, manifest-compose and DB-absorption prototypes (TypeScript 5, two without a lockfile, run by no gate) | ADR 0007 (appendix), 0008 (appendix), 0033 |
| [128](./128-dev-session-observability-and-selection.md) | Stack 1: one session event stream; #1588 append-only view; #1585 selection axes — collapses six reporting channels while implementing both issues | P1 | depends: none | #1588/#1585 SHIPPED in #1992; `DevSessionEvents` service moves to the supervisor PR; `progress.ts` stays (cross-flow phase bus) |
| [129](./129-artifact-writer-supervisor-unit-plan.md) | Stack 2: one ArtifactWriter (#1459); UnitSupervisor (#1104); unit-plan persistence (#1688) — deepens four shallow modules instead of bolting on | P1 | depends: 128 | #1104/#1688 SHIPPED in #1993; #1459 write-path SHIPPED in #1994; remaining: UnitSupervisor extraction + input-hash staleness |
| [130](./130-publish-kick-trace-ids.md) | Stack 3: publish→host advisory kick (#1828); trace ids + `bos logs --trace` (#1701) — independent lane | P1 | depends: none (parallel with 128/129) | SHIPPED in #1995; remaining: logger-façade deletion (17 sites), OTel production sink |
| [131](./131-contract-is-the-description.md) | The contract is the description — CLI reference, env reference, `llms.txt` generated (A); CLI remote verbs over contracts (B); conformant, scoped A2A card + endpoint (C) | P1 | depends: A none; B the module-registry line (#1536/#1824, needs renumber) | Phase A SHIPPED in the docs-generation PR (2027-01-01); B and C not started |
<<<<<<< HEAD
| [132](./132-json-only-composition-map.md) | The composition map is JSON-only — drop the generated TS view (its one consumer is the devtools panel; agents read JSON) | P2 | — | DONE on `advisor/132-json-only-map` (#2020, 2027-01-01 — panel imports `ui/src/lib/composition-map.json`; `renderTypeScript` and the TS-side strict/warn machinery deleted, −231 lines; the never-regress merge stays — review) |
| [133](./133-generator-native-composed-routes.md) | Generator-native composed routes — replace the route-tree widening + 1s poll guard with the generator's own `virtualRouteConfig` (spike) | P2 | — | DONE — verdict [NO-GO](./133-virtual-routes-verdict.md) (2027-01-01, rev 2): the mechanism works (physical-subtree augmentation, 38 stubs, green build) but virtual node paths don't participate in pathless-layout resolution — the generated types key `/_authenticated/settings` instead of the widening's mount-parented `/settings`, failing the operator's same-type-LSP bar; spike reverted, widening + guard stay; the precisely-specified upstream ask (types-only virtual routes with explicit parent ids) is in the verdict |
=======
| [132](./132-json-only-composition-map.md) | The composition map is JSON-only — drop the generated TS view (its one consumer is the devtools panel; agents read JSON) | P2 | — | DONE on `advisor/132-json-only-map` (#2020, 2027-01-01 — panel imports `ui/src/lib/composition-map.json`; `renderTypeScript`, `restoreRegressedOwners` + the previous-map merge, and the TS-side strict/warn machinery deleted, −231 lines; JSON map + widening untouched) |
| [133](./133-generator-native-composed-routes.md) | Generator-native composed routes — replace the route-tree widening + 1s poll guard with the generator's own `virtualRouteConfig` (spike) | P2 | — | DONE — spike + verdict ([133-virtual-routes-verdict.md](./133-virtual-routes-verdict.md), 2027-01-01): mechanism proven (physical-subtree augmentation composes core + composed routes in one generated tree; real build green, 38 stubs, typed unions native); GO with a mount-parenting + notFound-stub follow-up before the widening/guard deletion (~650 LOC) |
>>>>>>> 31f09ff15 (spike(every-plugin): composed routes enter the generator via virtualRouteConfig (plan 133))
| [102](./102-repo-audit-findings.md) | Repo audit findings — dead concepts, orphaned scripts, stale claims, benefit-prose; absorbs #738's unique passes (scaffold copy-paste drift, template double-sourcing) | P2 | — | TODO — findings report only; each removal PR re-verifies its premise before cutting |
