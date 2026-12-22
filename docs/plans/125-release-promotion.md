# Plan 125: Releases and environments — `main` is staging, production is a choice, managed by the platform

> **Executor instructions**: Work slice by slice. Slice 1 is the whole shape and
> must work end to end before Slice 2 starts. Run every verification command
> and confirm the expected result before moving on. On a STOP condition, stop
> and report — do not improvise. This plan supersedes the earlier Pit Lane plan
> and demo (withdrawn 2026-12-21).
>
> **Maintainer decisions (2026-12-21)**: the deployments plugin stays deleted
> and does not come back in the root app; the Alchemy `beta.88` and Effect 4.2
> upgrades are approved; production holds no secrets in the api vault —
> Alchemy manages them in the stack; when Alchemy or Effect can replace
> in-repo code, delete ours rather than keep both.

> **Drift check (run first)**: `git diff --stat ee81db92f..HEAD -- packages/everything-dev/src/services/hosting api/src/lib/reconciler.ts api/src/lib/hosting-adapter.ts api/src/contract.ts api/src/db/schema.ts pnpm-workspace.yaml`
> The "Current state" claims were read at `ee81db92f`. On a mismatch, re-read
> the live code before proceeding; treat a contradiction of a "Current state"
> bullet as a STOP condition.

## Status

- **Priority**: P1 (the hosted platform's first loop the maintainer can dogfood)
- **Effort**: M for Slice 1, L for the whole plan
- **Risk**: MED (Slice 1 changes where Alchemy records what is deployed; Slice 3 moves what production serves)
- **Depends on**: none hard. #1828 (publish→serving hand-off) makes previews feel instant but is not required
- **Category**: feature (hosted platform)
- **Planned at**: commit `ee81db92f`, 2026-12-21
- **Issue**: [#1233](https://github.com/everything-project/everything-dev/issues/1233) (Phase 1 implements it); part of the [#1738](https://github.com/everything-project/everything-dev/issues/1738) managed-tier epic
- **Lineage**: [ADR 0035](../adr/0035-deploy-console-hosting-adapter.md) (one hosting adapter seam, the reconciler makes publish the deploy), [Plan 079](./079-deployment-plane.md) (stages), [ADR 0043](../adr/0043-two-plane-boot.md) (two planes), [ADR 0079](../adr/0079-managed-tier.md) (the epic this plan feeds)

## Position vs the managed-tier epic (#1738)

This plan was drafted before the epic's design was read; reconciled 2026-12-22.
It does not compete with the epic — it feeds it:

- **Phase 1 IS [#1233](https://github.com/everything-project/everything-dev/issues/1233)**, the epic's load-bearing P0 prereq
  ("platform-side convergence is blind without it"). Its design questions are
  answered in Phase 1 below.
- **The reconciler-drift question was already answered upstream**: #1741/#1767
  shipped the image-drift trigger and deployment rings. The loop's remaining
  job is pointer convergence (a newly published pointer is new desired state,
  not drift) — so the loop stays, now with a per-stage lock, and drift repair
  rides the deploy it triggers. Recorded as the Phase 1 verdict below.
- **Phase 2/3's console surface** lands as part of #1742 (fleet upgrade
  console) / #1753 (managed-tier console UI), not a parallel build.
- **Slice 2's budget** feeds ticket 06 (substrate caps + usage rollups) and
  #1733's deferred economics; the PR-preview lane is the genuinely new piece.
- The dogfood path is the epic's own sequence: #1233 (this plan) → the #1637
  Fly pass (human) → #1219 merges → arm #1745 root-on-Fly → re-run the
  [#1729](https://github.com/everything-project/everything-dev/issues/1729) benchmark.

## Why this matters

Today a deploy is one motion: it builds, publishes and changes what production
serves. That couples three things that want to be separate — making a release,
showing it to someone, and deciding it's production. The model this plan adopts:

1. **A release is immutable.** One deploy produces one release: image digest,
   UI bundles and config snapshot, named by a digest.
2. **An environment points at a release.** Preview, staging and production are
   environments. Nothing is rebuilt to move between them.
3. **`main` always deploys to staging.**
4. **Production is a choice.** Promotion and rollback are the same move: point
   production at a different release.

Managed through the platform. The child's reusable workflow shrinks to "build a
release, point an environment at it".

## Current state (at `ee81db92f`)

- **Stages exist.** `hosting.stages.deploy/status/destroy` in `api/src/contract.ts`
  converge a named stage for a namespace to an image. The ledger is the api
  shell's `stage_deployments` table (`api/src/db/schema.ts:62`), keyed by stage.
- **Two substrates exist** behind one seam: docker and Fly with blue/green
  (`packages/everything-dev/src/services/hosting/adapter.ts`, `fly.ts`).
- **Alchemy state is local.** Both adapters build their stack with
  `State.localState()` (`fly.ts:201,234`), and so does `infra/alchemy.run.ts`.
  The record of what is deployed lives only in the process that ran the
  deploy, so the api server and a CI runner each hold their own. This is the
  blocker for platform-managed environments.
- **Secrets are already stack-managed** in `infra/alchemy.run.ts`
  (`Config.Redacted`, Fly secrets as resources); the api shell's vault is the
  older path.
- **A reconciler exists**, default off: `hosting.reconciler.watch` lists
  namespaces and every 15 s converges each to its latest published pointer
  digest (`api/src/lib/reconciler.ts`).
- **Promotion and rollback as pointer moves exist** on the CLI (`bos promote`,
  `bos rollback`); `/deploys` offers rollback in this repository only.
- **Alchemy**: pinned at `2.0.0-beta.87` (`pnpm-workspace.yaml`); `beta.88` is
  out and upgrades to Effect 4.2. The workspace pins Effect `4.1.4`.
- **The deployments plugin is gone on purpose.** Plan 079 says
  `plugins/deployments` shipped; it was deleted after problems and the
  maintainer has ruled it does not return in the root app. The routes and
  console are in the api shell and core ui today, which is the wrong home:
  the platform is its own responsibility. Where it moves is the app split
  (see "Where the platform code lives").

## What Alchemy gives this plan

| Need | Alchemy feature | Replaces |
|---|---|---|
| One truth for what is deployed | A state store backed by Postgres (custom state store) | `State.localState()` and the hand-kept `stage_deployments` list as truth |
| Platform-driven deploys | Programmatic deploy, plan, destroy | Shelling out to a CLI from an api route |
| Convergence | Drift detection and repair | Evaluated in Phase 1 — drift repairs to the *last-deployed* record and cannot converge to a newly published pointer, so the loop stays (the drift half is already upstream: #1741/#1767) |
| Preview databases | Copy-on-write Neon branches from a staging database | A fresh database per preview (we already depend on `@alchemy.run/neon`) |
| Production safety | Deletion protection | Nothing today |
| Adopting or renaming a stage | `Resource.lookup`, `renamedFrom` | Destroy and recreate |

Not for this plan: Cloudflare Worker previews, gradual rollouts, Nitro
sandboxes, the AI features.

## Where the platform code lives

The root app currently carries three jobs: the root of inheritance for every
child, the landing page, and the platform console. Splitting it into apps
under `/apps/` is a separate plan; this plan assumes the split's outcome:

- the **platform app** owns environments, releases, the budget, the deploy
  console and the hosting adapters. It may compose the root app's plugins
  through the contract; the root app does not include the platform.
- the **root app** is what children extend and the landing page, and changes
  rarely.
- **staging is an environment of an app, not an app.** A "staging app" would
  blur that; what is wanted from one (a place to try framework changes) is a
  sample app whose PRs get previews.

Until the split lands, Slice 1 is built against this repository's root app and
moves with the platform code when it moves. It must not be rebuilt as a plugin
in the root app.

## Split points (root app → apps under `/apps/`)

The split is executed move by move; each move leaves the root app deployable.
Inventory read at `ee81db92f`; confirm each list against the tree before moving
it.

| # | Moves out of the root app | Destination | What it takes with it |
|---|---|---|---|
| 1 | The deploy console and its server half: `ui/src/routes/_authenticated/_dashboard/deploys.tsx`, `api/src/lib/{deploy-history,rollback-service,reconciler,reconciler-schema,hosting-adapter}.ts`, the `hosting.*` and `nodes.*` routes in `api/src/contract.ts` | **Platform app** | The `stage_deployments` and node-binding tables (migrations move with the data; expand-then-contract across the move) |
| 2 | The hosting adapters (`packages/everything-dev/src/services/hosting/`) and `infra/` | **Platform app** (a package only the platform app depends on) | `flyAppName`, the `HostingAdapter` seam, `alchemy.run.ts` |
| 3 | The api vault: `api/src/lib/{secrets-store,sealed-box,runtime-databases}.ts` and the `secrets.*` routes | **Deleted**, not moved — Alchemy manages secrets in the stack (Phase 1 step 5) | The vault tables, once no stage reads them |
| 4 | `apps/upload/` | Already separate; it becomes a dependency the platform app calls | Nothing |

- **Root app keeps:** the landing page, the docs plugin, the base composition
  that children `extends`, auth, and the scaffold starters (`apps/build`,
  `apps/dev`, `apps/auth` as already planned in `apps/README.md`).
- **Domains (maintainer, 2026-12-21):** `everythingproject.org` is the root
  app and landing page; `everything.dev` is the platform app and the zone
  child apps live on (`*.everything.dev`); `everything.market` is a child app
  built on the framework, with its own marketplaces on `*.everything.market`
  — the first real user of previews, staging and promotion.
- **How a child references the root — checked at `ee81db92f`:** by the
  registry ref, not the DNS name. Children extend
  `bos://dev.everything.near/everything.dev` (`docs/book/03-configuration.md`)
  — a NEAR account plus a gateway label that happens to read like the domain.
  So the root's composition keeps that ref whatever hostname its landing page
  is served from; moving the landing to `everythingproject.org` moves no
  child.
- **Open, for the maintainer:**
  - which composition answers the apex `everything.dev` and which answers
    `*.everything.dev` once the platform app exists. Today the root's
    `domain: "everything.dev"` covers both; two compositions cannot claim the
    same zone without a routing rule between them.
  - whether `plugins/registry` (discovery) is platform or root.
  - the platform composition's own gateway label (`platform` is the
    placeholder).
- **Composition direction:** the platform app composes root plugins through the
  contract. The root never includes the platform.
- **Bootstrap order:** the platform app's first deploy is by hand (`bos
  deploy`); after that its production promotes its own staging.

Move 1 is the one Plan 125 depends on: Slice 1 is built against this repository
until it lands, and moves with the code after.

## Slice 1 — The whole shape, on this repository

### Phase 0 — Settle the ground

1. Bump Alchemy to `beta.88` and Effect to 4.2, with the `@distilled.cloud/*`
   rc.24 override that makes the graph installable — see the Done note below
   and [#1831](https://github.com/everything-project/everything-dev/issues/1831)
   for the removal checklist.
2. Fix the Phase 079 README row to say the plugin was deleted deliberately. —
   done in this PR.

**Verification**: `pnpm run typecheck` and `pnpm --filter everything-dev run
test:vital` pass on the resulting pins.

**Done (2026-12-21, PR #1829)** — the bump landed **with a workaround**
(#1831):

- Alchemy and its providers `beta.88`, Effect family `4.2.1`,
  `v2-catalog.ts` regenerated with `pnpm run sync-catalog`.
- The bump's first cut broke the standalone-install gate: Alchemy `beta.88`
  pins its own `@distilled.cloud/*` packages at `1.0.0-rc.23`, which declare an
  Effect peer of `~4.1.7`, while Alchemy `beta.88` itself declares `~4.2.0` —
  the peer intersection is empty, and pnpm resolves the conflict by installing
  no `effect` at all, so `pnpm add everything-dev` into a fresh project cannot
  import. `main`'s pins (Alchemy `beta.87` / Effect `4.1.4` / distilled
  `rc.20`) intersect and install.
- The fix: every workspace that installs the framework overrides the
  `@distilled.cloud/*` train to `1.0.0-rc.24` (same release train, Effect peer
  `~4.2.0`). It lives in the root `pnpm-workspace.yaml`, in
  `CATALOG_PINNED_OVERRIDE_KEYS` (so `bos init`/sync/upgrade write the rows
  into every child workspace from its catalog), and in the standalone-install
  gate's raw-pnpm lane. **Remove it when Alchemy pins a distilled that accepts
  Effect 4.2 — [#1831](https://github.com/everything-project/everything-dev/issues/1831)
  has the checklist.**
- `schema-artifacts/gen.ts`: Effect 4.2 removed
  `SchemaRepresentation.toCodeDocument`; `compileTypes` now uses
  `Codegen.Module.addSchemas`. The emitted module differs in three cosmetic
  ways (the import is `import * as Schema from "effect/Schema"` instead of
  `{ Schema } from "effect"`, generated declaration names are sanitised ids
  with positional aliases, and blank lines differ); nothing in the repo pins
  the text — 97 schema-artifact tests pass. `Codegen` is marked experimental
  by Effect (7 lint warnings).
- `hosting/fly.ts`: three `as Layer<…>` / `as Effect<…>` casts that hid a real
  `ConfigError` in the layer's error channel. `flyHostingLayers` now returns
  `Layer<…, ConfigError>` and `api/src/lib/hosting-adapter.ts` widened to
  match; its one caller already wraps the load in `Effect.result` and falls
  back to the unavailable adapter, so a missing variable is now a reported
  failure instead of a hidden one.
- `infra/` upgraded to the same pins (Alchemy `beta.88`, Effect `4.2.1`,
  distilled `rc.24` via its own overrides) — its earlier install failure was
  pnpm's ignored-builds error, fixed by `ignoreScripts: true` in its
  workspace settings, matching the root.
- Not from the upgrade, found while verifying:
  `prune-runtime-node-modules.test.ts` › "passes a tree that serves every
  declared name" fails from run to run on the *unchanged* tree (flaky,
  tree-state-dependent). File it; out of scope here.

### Phase 1 — One truth for what is deployed — DONE, this is [#1233](https://github.com/everything-project/everything-dev/issues/1233)

Implemented on the stacked PR (branch `t3/plan-125-phase-1`, 2026-12-22):

1. **The store** (`api/src/lib/alchemy-state-store.ts`): Alchemy's
   `StateService` over the api shell's database — one `alchemy_state` row per
   resource FQN (or the `__stack_output__` bookkeeping key) under a
   (stack, stage) pair; JSON bundle per row, nothing modelled relationally.
   Drizzle table + migration `0006_glorious_emma_frost.sql`. Nine tests:
   round trips, output bookkeeping, replaced-resource pickup, stack/stage
   listings, stage deletion.
2. **Both adapters take the store** (`FlyHostingOptions.state` /
   `DockerHostingOptions.state`); omitted → `State.localState()` as before,
   so the CLI stage path and unit harnesses are untouched. The api passes
   `PostgresStateLayer` in its `initialize` stack, provisioned from the same
   `DatabaseLive` as everything else.
3. **`stage_deployments` stays the readable ledger** — unchanged this phase.
4. **Drift verdict (recorded per the plan's rule)**: Alchemy's
   `Drift.detect/repair` reconciles cloud state back to the *last-deployed*
   record — it cannot express converging a stage to a *newly published
   pointer*, which is a deploy with new desired inputs, not drift. The
   reconciler loop stays as the pointer-convergence control loop; the drift
   half is already upstream (#1741/#1767's image-drift trigger + rings). Not
   replaced.
5. **Concurrency (#1233's design question)**: a per-stage advisory lock
   (`pg_advisory_xact_lock` keyed `account/gateway/stage`, held for the
   transaction) wraps both deploy paths that race — the reconciler tick and
   the `hosting.stages.deploy` route (`api/src/lib/stage-lock.ts`).
6. **Secrets at rest (#1233's design question)**: the store seals
   `{__redacted__: …}` values with Alchemy's `passphraseEncryption`
   (AES-256-GCM, data keys wrapped by a scrypt-derived key) whenever
   `ALCHEMY_STATE_PASSPHRASE` is set in the api's environment — the key's
   location **is** that env var, a deployment secret of the api instance kept
   beside `API_DATABASE_URL`. Unset → plaintext, like the local store.
   Swapping to the vault's KEK (or a KMS `StateEncryption`) is a layer swap,
   not a store rewrite.

**Verification**: nine store tests green (including at-rest ciphertext and
plain-store-refuses-sealed-rows); api suite green; typecheck/lint clean. The
reconciler-docker e2e is the remaining proof under docker (Phase 1 note: run
it where docker is available — the shared store means a stage deployed by CI
is adoptable by the api without the state dir travelling).

### Phase 2 — Three environments, one release record

1. **A release record**: image digest, bundle digests, config snapshot digest,
   actor and source (`main` | `pr:<n>` | `promote`), written once and never
   edited.
2. Three stages on this repository: `staging`, `production`, and a manual
   `preview-<name>` created from the console.
3. **`main` → staging**: the Deploy train's publish leg points `staging` at
   the new release. Production is not touched by a merge.
4. `/deploys` shows the three environments with the release each points at.

**Verification**: two merges to `main` produce two releases; `staging` points
at the second; `production` still serves the first; both releases are listed.

**STOP**: the train's smoke gate currently runs against what will become
production. It must run against the staging stage before Phase 2 merges.

### Phase 3 — Production is a choice

1. **Promote**: point `production` at a release. The instance is replaced
   blue/green. Mark the production stage's resources with deletion protection.
2. **Roll back**: the same move to an earlier release.
3. **Eligibility check before the move**: staging serves that exact release,
   its health is green, no drift is reported for it, and production has not
   changed since the release was chosen. A disagreement stops the move and
   names the check.
4. `/deploys` gets a Promote button on a staging release and a Roll back
   button on an earlier one.

**Verification**: promote, then roll back; production serves the original
release at the end. An unhealthy staging release is refused with the reason.

**Dogfood point**: from here the maintainer uses it for every change to this
repository. Stop and use it before building Slice 2.

## Slice 2 — Every PR, paid for

### Phase 4 — Every PR is deployed

1. On PR open and each push, build a release and create stage `preview-<n>`.
2. **UI-only changes create no machine**: the shared host serves the preview.
   Classify the diff by whether the image digest moved.
3. **Backend changes get an auto-stop Fly Machine**, with a copy-on-write
   Neon branch of staging's database.
4. Destroy the preview when the PR closes or after a TTL (default 7 days).

**Verification**: a UI-only PR gets a URL and no machine; a backend PR gets a
machine that stops when idle; closing the PR destroys it.

### Phase 5 — The deployment budget

1. An admin sets a budget. **Unit: machine-seconds and publishes.**
2. A spend ledger per app, environment and PR; every machine start/stop and
   publish writes an estimated cost.
3. A deploy that would exceed the budget is refused with the amount. A per-PR
   cap protects the app's budget. "Sponsored" means the PR draws from the
   app's budget.

**Verification**: unit tests for the ledger and refusal; an integration test
where a zero budget refuses a backend preview and allows a UI-only one.

**STOP**: prices come from published provider list prices in one module.

### Phase 6 — Scheduled promotion, and what a child repo looks like

1. A per-app setting: manual, or automatic at a chosen time. Automatic moves
   only an eligible release (Phase 3's check).
2. `consumer-deploy.yml` becomes "build a release, point an environment at
   it". No Railway token, no staging branch. `staging.yml` is retired.

**Verification**: `bos init` a child, open a PR, merge, promote, with no
workflow edits and no infrastructure credentials.

## Risks

| Risk | Handling |
|---|---|
| **Migrations.** Boot migrations apply automatically, so promoting an image with a new migration changes production's database and an image rollback does not undo it | Before a promotion that moves the image, refuse if any pending migration is destructive; expand-then-contract is the rule |
| Two generations live at once | Already the model; the backward-compatibility rule in [deploy-flow.md](../agents/deploy-flow.md) becomes required |
| Sealed secrets in shared state | Phase 1 STOP condition; the api vault is retired, not carried |
| Platform holds spend | The budget is a limit, not billing |

## Decisions for the maintainer

1. Before Phase 5: the pricing unit's default budget for a new app.
2. Before Phase 6: automatic promotion is opt-in (this plan assumes so).
3. Before Phase 4: preview TTL (this plan assumes 7 days).

## Adopted from Pit Lane

The eligibility check before moving a pointer; a per-deploy record with named
segments and an estimated cost; every skip names its reason.
