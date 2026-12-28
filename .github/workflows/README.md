# GitHub Actions Workflows

## Overview

This repository is the base everything.dev runtime — the source of truth for the published framework packages (`everything-dev`, `every-plugin`, `better-near-auth`), the universal runtime image, and the everything.dev app itself. The reusable child-repo workflows (`consumer-*.yml`) live here too. The end-to-end story — merge → the release train → how the new generation reaches users, and what each deploy failure means — is [`docs/agents/deploy-flow.md`](../../docs/agents/deploy-flow.md).

Workflows:

- `CI` — lint, audit, typecheck, framework tests, and the vital-plane suites (pull requests only; slow regression suites are `workflow_dispatch`-only for triage)
- `Deploy` — **the single release train** (issue #575): gate → release delta → regression gate → npm publish → GHCR image (release-conditional version tags) → `bos deploy` (build → bundle upload → FastKV config + platform-manifest publish → smoke → Railway) → post-train invariant → skill-drift dispatch, plus a pointer audit on every failed or cancelled deploy (a dead train must not leave an unverified publish live silently). One workflow owns push to `main`; every leg is idempotent, so recovery is re-dispatch from HEAD
- `Staging` — the same deployment against the staging environment (`--env staging`, triggered by push to the `staging` branch)
- `Release` — changesets version-PR only: consumes pending changesets into the "chore: version packages" PR. It **never publishes** — the npm publish lives in the Deploy train, gated on release-delta detection and the release-tier regression
- `Full regression` — reusable matrix (`regression-full.yml`): unit + dev + start + backcompat + framework regression as PARALLEL planes (wall = slowest plane), tiered by input — `tier: init` = the init lane alone (called by `ci.yml` on PRs that touch what `bos init` copies), `tier: release` = init lane + unit + start (the publish gate, called by the Deploy train), `tier: nightly` = unit + backcompat + dev + start + framework (the nightly canaries the dev + framework planes and the published chain)
- `Backcompat nightly` — nightly main-tip proof: the registry sentinel plus the regression matrix (`tier: nightly`) via `regression-full.yml`
- `Spawn loop` — weekly agent-only pass over the front door from a clean machine (#1441): install the published CLI, `bos init` → `bos plugin add` → `bos verify` → `bos dev` (time-to-URL), with the deploy train's last green duration as the publish-leg reference (`scripts/spawn-loop.mjs`); every run records timings in the job summary, failed legs file `spawn-loop friction:` issues
- `Issue reconcile` — daily read-only tracker audit: fixed-but-open issues (merged PR bodies carrying closing keywords), stale `Blocked by:` links, `needs-triage` backlog age; auto-close and report-commenting are `workflow_dispatch` opt-ins (issue #957)
- `consumer-ci` / `consumer-deploy` / `consumer-staging` — reusable workflows for generated child repos (see [Consumer workflows](#consumer-workflows))

Design: the test tiers run where a decision is made (docs/agents/testing.md) — T0 local lefthook hooks, T1 vital-plane CI on pull requests, T2 the regression gate (init lane + unit + start, `tier: release`) before a release and the main-tip canary nightly (`tier: nightly` — parallel planes). There is no `push: main` CI trigger and no merge queue. `Deploy` and `Release` trigger directly on push and gate themselves: they re-verify the commit is still the main tip (stale runs skip; the run for the new tip trains instead). Deploy additionally skips when the merged diff touches no runtime-relevant paths (the gate's relevance check errs toward deploying, and `workflow_dispatch` always deploys).

**The single train (issue #575).** One workflow owns push to `main`:

1. **gate** — tip-guard + runtime-relevance (unchanged)
2. **delta** — the release decision from live state, never git history: `scripts/train-release-delta.mts` runs the CLI train's own decision core (`computeReleaseDelta`) over the npm registry (is every publishable package's version served?) and the FastKV platform-manifest pointer (does the published `frameworkVersion` trail the repo's?). Outputs `release` and the drift flags (`npm_drift`, `pointer_drift`, `tag_drift`, `assets_drift`, `publish_drift`)
3. **regression** — on release legs only: the full matrix at `tier: release` gates the publish (CI-gates-at-last: the npm publish now waits for validation instead of racing it)
4. **npm** — only when `npm_drift` and the regression went green: `pnpm run release` publishes the framework packages (rc dist-tag in pre mode) and cuts their git-tagged releases, then the skill-drift review is dispatched. npm OIDC diagnostics dump on failure
5. **image** — builds/pushes the runtime image; `sha-<short>` always, the exact `v<version>` tag and the floating `v<major>`/`:latest`/`:rc` refs **on release legs only** — version tags stay append-only on non-release deploys (the same `conditionImageTags` rule the CLI enforces), which is the property pinned children's digest derivation depends on. Runs when the publish leg succeeded or nothing in it had drifted — pointer-drift-only release legs (the re-dispatch after a post-npm failure) build and deploy instead of silently skipping
6. **deploy** — `bos deploy --smoke`: preflight (npm gate as the ship-ahead backstop), builds, bundle upload, the FastKV publish whose single atomic write carries the config, the immutable `versions/<v>.json` record, and the `manifest.json` thin-tag flip **on release legs only** (non-release deploys write no manifest keys), the boot smoke, and the Railway pin. The job records the pre-deploy pointer digest for the pointer-audit leg
7. **pointer-audit** — on a failed or cancelled deploy: compares the live discovery-index `configDigest` to the pre-deploy baseline (`scripts/train-invariant.mjs --pointer-audit`). Unchanged proves the dead train moved nothing live; changed fails loud with the recovery path (`bos rollback` or re-dispatch) — a config the gate never verified must not sit live quietly. Read-only; it never rolls back on its own
8. **invariant** — release legs only: npm dist-tag == pointer `frameworkVersion` == versioned-slot digest readback == image version-tag digest (`scripts/train-invariant.mjs`); any mismatch fails the run loudly — recovery is re-dispatch, never a hand-pinned surface
9. **dispatch-skills** — after a successful npm publish

A non-release push runs gate → delta → image (`sha-<short>` only) → deploy only: no regression, no npm leg, no manifest keys, no version-tag pushes, no invariant. `release.yml` runs beside the train and only maintains the version PR.

The changesets version PR never runs the matrix: `detect-changes` fast-paths `changeset-release/*` PRs to an all-skipped run, so the required `CI gate` check goes green immediately (`package.json`-only diffs would otherwise trip every `detect-changes` arm). The release plane's validation is the train's own regression leg — it runs on the version PR's merge, before the npm publish. The version PR merges via the manual merge button.

`Staging` runs independently on push to the `staging` branch, deploying with the config's staging env (`staging.account`/`staging.domain` in `bos.app.ts`).

## Workflows

### CI (`ci.yml`)

**Trigger:** Pull requests or `workflow_dispatch`. There is deliberately **no** `push: main` trigger — PR CI is the vital plane (T1 in docs/agents/testing.md); the full matrix is owned by the Deploy train's release gate and the nightly (T2).

**Purpose:** Lint, typecheck, security audit, framework tests, and regression suites — folded into one required check, `CI gate`.

**Jobs:**
1. `detect-changes` — diffs against the base to gate the test jobs by changed paths (includes the authored config files `bos.app.ts`/`bos.dev.ts` and `tsconfig.base.json`)
2. `lint-and-typecheck` — install, build, audit, lint, typecheck
3. `framework-tests` — `everything-dev` tests (only if framework packages changed)
4. `plugin-tests` — `every-plugin` tests (only if `every-plugin` changed)
5. `host-tests` — host test suite (only if `host/`, `ui/`, or packages changed)
6. `regression-unit` — the regression lib's own unit tests (path-gated, ~1 min)
7. `init-lane` — the born-healthy init lane (scaffold matrix, boot gates, provider replacement) as `regression-full.yml` at `tier: init`; runs when the diff touches what `bos init` copies — this repo's own tree is the starter template — in parallel with the unit jobs
8. `regression-browser-smoke` — the app-load spec; ui-only PRs pay this instead of the full browser matrix
9. `regression-http` / `regression-framework` / `regression-browser` / `regression-http-start` / `regression-browser-start` — the T2 stack suites; **`workflow_dispatch`-only for triage** (the release gate and the nightly run them for real via `regression-full.yml`)
10. `regression-image` — builds the docker regression fixture once per dispatch run and exports the shared builder-stage layers to a GHCR buildcache ref the Deploy image job imports
11. `ci-gate` — the umbrella required check (`CI gate`): succeeds when every suite succeeded or was legitimately skipped by `detect-changes`, fails on any failure or cancellation. This is the only check to require on PRs — path-gated jobs cannot be required directly, because a required check never treats "skipped" as success.
12. `mirror-images` — standalone (not part of CI): weekly/dispatchable refresh of the org's GHCR base-image mirror (`mirror-node`/`mirror-postgres`/`mirror-redis`, synced from the upstream library — Docker Hub and ECR Public both rate-limit shared CI egress IPs)

**Key design decisions:**
- Generated types (`types:gen`) are produced on demand: `pnpm run typecheck` chains `types:gen` first, `bos dev`/`bos build`/`bos publish` regenerate via `generateCodeArtifacts` — no postinstall hook exists (it was dead code under `--ignore-scripts` installs).
- `detect-changes` uses native `git diff` (no third-party action). For `workflow_dispatch`, all tests run unconditionally.
- Playwright browsers are cached by `pnpm-lock.yaml` hash. System deps are probe-gated: `install-deps --dry-run` (a local `apt-get install -s` simulation — no `apt-get update`, no network) runs unconditionally, and the bounded real install only fires when a non-font package is missing. This kills the apt surface that hung three CI runs on 2026-10-23: `install-deps` used to run `apt-get update` on every job even when everything was already installed. Font packages are exempt from the gate (launch validation never checks them; the suites assert DOM text, not rendered glyphs), and a failed probe degrades to the real install. The pattern lives in the reusable composite action `.github/actions/install-playwright` — child repos (or any project) can reference it cross-repo instead of hand-copying the steps.
- Every installing job caches the pnpm store (same pattern as `consumer-ci.yml`) — cold-cache network installs only happen when the lockfile changes.
- `lint-and-typecheck` and `host-tests` cache `repos/effect` (the 61MB Effect monorepo clone `pnpm run prepare` creates), keyed on the pinned effect tag in the prepare script.
- The three `start:*` regression suites share one docker build: `regression-image` builds `--target regression` once, pushes it to `ghcr.io/<repo>:regression-ci` as a digest-pinned ref, and the start suites pull it (`REGRESSION_PREBUILT_IMAGE` → `regression-stack.mjs` skips the build; local runs and CI fallback build as before).
- Docker layer caching uses a GHCR registry buildcache (`ghcr.io/<repo>:buildcache`, `type=registry,mode=max`) — the gha backend's 10GB repo cap can't hold this monorepo's GB-scale node_modules layers. Note the cache-mount pnpm store *inside* the image build is never exported (BuildKit cache mounts aren't part of layer caches), so the win is the shared builder-stage layers (base, install, framework builds) — the deploy image job imports them for the same SHA CI just built.
- `cancel-in-progress: true` is safe for CI — a cancelled run reports a red `CI gate`, which PR branch protection (and nothing else) consumes.
- Skipped jobs in `needs` never break the gate: the `ci-gate` umbrella accepts `success` or `skipped` for every suite job and only fails on `failure`/`cancelled`.
- Deploy reads its config from FastKV at runtime (`BOS_ACCOUNT`/`BOS_GATEWAY` on Railway), so nothing needs to be committed back after a deploy.

### Release (`release.yml`)

**Trigger:** Push to `main`, or `workflow_dispatch` (manual retry — guarded to `main`).

**Purpose:** Version-PR maintenance only (issue #575). The workflow consumes pending changesets into the "chore: version packages" PR and nothing else — no publish mode, no npm, no regression gate of its own.

**Lifecycle:**

```
1. Developer creates changeset          →  pnpm run changeset
2. Developer opens a PR                 →  CI runs the vital plane (lint,
                                           typecheck, path-gated units, the
                                           ui-only smoke on ui PRs)
3. Developer merges the PR              →  Release runs on the push to main →
                                           pending changesets: opens/updates
                                           the "chore: version packages" PR —
                                           merging that PR is the release lever
                                           (a maintainer merge button click)
4. Version Packages PR merges           →  no changesets remain; the push is
                                           an ordinary push to main, and the
                                           Deploy train owns it end to end:
                                           the delta detects the unpublished
                                           versions → regression (tier: release)
                                           → npm publish + release git tags →
                                           image with version tags → bos deploy
                                           (config + platform manifest) → smoke
                                           → Railway → invariant
5. Final release after RC               →  add a changeset, `pnpm changeset pre exit`,
                                           merge the version PR, final train
```

This is the [changesets/action](https://github.com/changesets/changesets) setup in version-PR-only mode (`version:` input, no `publish:`). The publish logic lives in `scripts/publish-release-packages.ts` via `pnpm run release` — invoked by the **Deploy train's npm leg**, which builds every publishable workspace itself before staging and publishing. Generated child repos use the separate template at `.github/templates/workflows/release.yml` (`workflow_run`-triggered on CI success, version-PR + workspace GitHub Releases, no npm publish).

**Release operations — the version PR is the release lever, merged by hand:**
- Releases ship when you merge the version PR: merging "chore: version packages" is an ordinary push to `main` that fires the Deploy train — the delta runs the regression gate, publishes npm, moves the image tags, and deploys. The PR is created/updated by the Release workflow whenever changesets are pending.
- **Where to merge by hand:** the PR's Conversation tab (the green Merge control at the bottom).
- **Do NOT automate the merge:** auto-merge engaged with `GITHUB_TOKEN` performs the merge as `app/github-actions`, and GitHub's event-recursion guard swallows that token's push events — the rc strands silently until an unrelated merge fires the workflows (the Nov-03 stranding). A parked release is simply an unmerged version PR.
- **`cancel-in-progress: true`** on Release concurrency: the run for the newest tip supersedes (older tip-runs were already skipping), and concurrent version-PR branches can't force-push over each other.

### Deploy (`deploy.yml`) — the release train

**Trigger:** Push to `main`, or `workflow_dispatch` (guarded to `main`; `verbose` shows full build output).

**Purpose:** The ONE train (issue #575): gate → delta → regression → publish → image → deploy → invariant → dispatch-skills, detailed in [the overview](#overview). Recovery is re-dispatch from HEAD — every leg is idempotent (the npm staging is registry-idempotent, image tags are content-addressed, the config publish is an atomic snapshot write, the invariant re-reads live state).

**Jobs and gates:**
- `gate` verifies the commit is still the tip of `main` — if `main` moved on, this run is skipped and the run queued for the new tip trains instead — and that the merged diff touches runtime-relevant paths
- `delta` computes the release decision from live state via the CLI's own `computeReleaseDelta` (`scripts/train-release-delta.mts`, run through tsx over the package source): `npmDrift` (a publishable workspace's version is missing from npm) and `pointerDrift` (the published pointer trails the repo), and the release record's `tagDrift`/`assetsDrift` (ADR 0078). npm read failures read as clean (the CLI's preflight npm gate re-checks before shipping); a pointer read failure fails the step loud — the release leg is never guessed
- `regression` (release legs) — the full matrix at `tier: release` before npm sees bytes
- `npm` (when `npmDrift`) — OIDC trusted publishing; no `NPM_TOKEN` secret needed: `NODE_AUTH_TOKEN` is unused and `npm publish --provenance` authenticates via the OIDC token provisioned by `id-token: write` and `actions/setup-node` without `registry-url`. The same step cuts the release git tags with `gh`, so it carries `GH_TOKEN: ${{ github.token }}` (the job's `contents: write` covers it). npm OIDC diagnostics dump on failure
- `image` — self-contained (the Dockerfile builds all workspaces from source in-image — no node/pnpm setup); it fails fast and blocks the deploy job when it cannot push the image or capture its digest. Version tags (`v<version>`, `v<major>`, `:latest`, `:rc`) move on release legs only — the workflow-side twin of the CLI's `conditionImageTags`
- `deploy` — `pnpm run bos deploy --smoke`: preflight (fails fast on config/signing/storage credentials before any build; the npm gate waits up to 15 minutes for the registry so bundles never ship ahead of npm — the train's npm leg makes that wait a no-op on release pushes), staleness-checked prerequisite builds + workspace builds, bundle upload to the R2-backed storage at `cdn.everything.dev`, FastKV publish with read-back confirmation (release legs write the platform manifest's record + thin tag in the same atomic write; non-release deploys write no manifest keys), the post-publish boot smoke, and a pull-only Railway deploy pinned to the pre-pushed image digest (handed over as `BOS_IMAGE_DIGEST`; generated thin `FROM <image>@sha256:<digest>` Dockerfile — Railway never rebuilds, ADR 0021). A red smoke rolls the config back to the previous snapshot (transient registry failures — HTTP 429/5xx — retry with backoff before the rollback gives up). The job captures the pre-deploy pointer digest (`--pointer-digest`) as its output for the audit leg
- `pointer-audit` (failed or cancelled deploys) — `scripts/train-invariant.mjs --pointer-audit --expect <baseline>` compares the live discovery-index `configDigest` to the pre-deploy baseline. Unchanged → green with a notice; changed → the run fails loud naming both digests and the recovery path. A missing baseline (cancel before capture, or a failed capture read) degrades to a warning, never a lie
- `invariant` (release legs) — `scripts/train-invariant.mjs` (zero-dependency node, no token required) reads the npm packument, the FastKV pointer + version record, and the GHCR manifest for `v<version>` and fails the run on any disagreement between npm dist-tag, pointer version, slot digest, and image digest. `--dry-run` prints what would be compared without fetching
- `dispatch-skills` — after a successful npm publish (moved from release.yml: this is the only publish path now)

**Behavior:**
- A non-release push pays only gate → delta → image (sha tag) → deploy — no regression, no npm, no manifest keys, no version-tag pushes
- Checks out the pushed commit (`github.sha`) in every job
- Does **not** commit anything back — the runtime fetches the published config from FastKV (`bos start` resolves `BOS_ACCOUNT`/`BOS_GATEWAY`); the authored `bos.app.ts` is the publish *input*, not the deploy output
- A failed regression on a release leg skips npm, image, deploy, and invariant — the run goes red at the gate, nothing half-ships

**Following a red pointer audit** — the audit failed because a failed or cancelled train left the live pointer moved while its automatic rollback did not land (a registry rate limit — HTTP 429 — or another publish failure): a config the gate never verified is live and the serving host may adopt it. The audit is read-only; it never rolls back on its own. Recovery, in order:
1. Read the deploy log for where the train died, and check `/.well-known/version` — which `pointerDigest` serves and what `watch.lastOutcome` says.
2. Fix the failure and re-dispatch from HEAD: every train leg is idempotent and the re-run republishes a verified config (this also moves the image and the backends together, which a rollback does not).
3. To close the window immediately instead, restore the previous pointer from a checkout with signing credentials: `bos rollback --list-only` surveys the publish history, `bos rollback --previous` republishes the pre-deploy snapshot (SRI-verified, `--dry-run` to preview). A rollback republishes the config only — the image and Railway pin stay where they are, so re-dispatch from HEAD remains the full heal.

**Secrets:** `NEAR_PRIVATE_KEY` (FastKV config publish), `BOS_STORAGE_API_KEY` (bundle upload — a scoped deploy key minted once with `bos login --key`; it passes the upload service's `bundles:write` verification and is scope-checked to the authored config's account/gateway), `RAILWAY_TOKEN` (Railway deploy). GHCR push needs `packages: write` (image job only).

**`cancel-in-progress: false`** — interrupting the train mid-flight could leave the FastKV config and the live image from different versions. Queued trains pick up the latest main when they run; a failed or cancelled train is audited by the `pointer-audit` leg (loud if the pointer moved unverified) and healed by re-dispatch from HEAD (idempotent legs).

**Preflight npm gate (`waitForFrameworkPackages`):** the CLI deploy waits for the registry instead of refusing in the release window (poll every 15s, 15-min budget, cache-busted version endpoint, per-minute progress lines). With the npm leg in the train (#575) the wait is a no-op on release pushes — npm published minutes earlier in the same run — and remains the backstop for manual deploys. The invariant is unchanged — bundles never ship ahead of npm. A registry outage never blocks (unchanged: unverifiable state = warn and continue).

### Staging (`staging.yml`)

**Trigger:** Push to the `staging` branch, or `workflow_dispatch` (guarded to the `staging` branch).

**Purpose:** Run the same deployment against the staging env (`bos deploy --env staging`): account/gateway switch to the config's `staging.*` values, bundles and config publish under the staging namespace, and the Railway deploy targets the staging service (`RAILWAY_STAGING_TOKEN`).

**Differences from production (intentional):**
- The image is pushed under its own namespace — `BOS_IMAGE: ghcr.io/everything-project/everything-dev-staging` — so staging runs never move the production image tags
- No post-deploy verification parity yet: the bundle compatibility check and the remote smoke test assert production URLs and are production-only today
- The staging train predates the single-train split (#575): it runs `bos deploy --env staging` directly, without the delta/regression/publish legs (staging never publishes npm)

**Required GitHub secrets for staging:**
- `NEAR_TESTNET_PRIVATE_KEY` — signs the staging FastKV config publish
- `BOS_STAGING_STORAGE_API_KEY` — staging bundle upload (optional; a deploy key minted with `bos login --key --env staging` when the config's staging domain differs from the production domain — otherwise `BOS_STORAGE_API_KEY` matches both)
- `RAILWAY_STAGING_TOKEN` — the staging Railway service token

### Issue reconcile (`issue-reconcile.yml`)

**Trigger:** Daily schedule (`23 21 * * *`) or `workflow_dispatch`.

**Purpose:** The reconciliation automation from issue #957 — keeps the tracker honest between human triage sessions. One batched-GraphQL sweep (no clone, no install): merged PRs since the previous successful run whose bodies carry `Fixes/Closes/Resolves #N` against an issue still open, open issues whose stated `Blocked by:` blockers are closed, and `needs-triage` issues older than 7 days. The report lands in the run summary.

**Behavior:**
- Read-only by default: nothing is written to issues. The sweep window is the previous successful run's timestamp (`actions: read`), so a cancelled run only widens the next one; on a first run it falls back to the `lookback-days` input (default 14).
- `auto-close` (off by default) closes fixed-but-open issues with the credit-comment pattern the manual sweeps used (#478/#473/#739/#920); `tracking-issue` posts the report as a comment on one issue. Both only run on explicit `workflow_dispatch` — the `enforce` job carries the only `issues: write` permission and is skipped otherwise.

The parse logic lives in `scripts/issue-reconcile.mjs` (zero-dependency node, `--since/--out` report mode, `--apply` write mode).

## Consumer workflows

The `consumer-*.yml` workflows are `workflow_call`-only — they never run in this repo. Generated child repos call them from thin wrapper workflows under `.github/templates/workflows/`:

- `consumer-ci.yml` — install, audit, biome, typecheck, test (from the child's standard scripts)
- `consumer-deploy.yml` — checkout the CI-validated commit, install, `pnpm run bos deploy`
- `consumer-staging.yml` — checkout the pushed commit, install, `pnpm run bos deploy --env staging`

Deploy legs are tier-aware (ADR 0020/0021): a child runtime (no `ci.image`, no Dockerfile at the config root) inherits the root's universal image, so the image and smoke legs soft-skip with a notice; the Railway leg redeploys without a digest when `RAILWAY_TOKEN` and `ci.railway.service` (inherited or set) are present, and soft-skips otherwise. The deploy exits 0 whenever the config publishes and no leg failed — `RAILWAY_TOKEN` is optional for consumers.

**Railway token scoping — children are tiered (ADR 0035 addendum):** Railway authorizes CLI verbs by token scope, so the child leg degrades cleanly by what the repo holds:
- **Publish-only** — set no railway token at all: the leg soft-skips and the deploy exits green. Nothing restarts the service, so the running deployment keeps its boot-time config until something redeploys (the #526 reconciler's job) or someone restarts manually.
- **Project-scoped `RAILWAY_TOKEN` (default)** — the leg runs a plain `redeploy --from-source` reload; the freshly published config is picked up because the runtime boots identity-driven from FastKV. When the platform pin resolves but the source wasn't repointed, the leg prints a drift notice: the service source follows the pin only under the workspace token, so after a `bos upgrade` the redeploy keeps pulling whatever ref the source points at — either opt into pin-following or repoint manually at upgrade time.
- **Workspace-scoped `RAILWAY_API_TOKEN` (opt-in advanced)** — plus the `RAILWAY_PROJECT_ID` / `RAILWAY_ENVIRONMENT_ID` repo vars: the leg repoints the service source to the platform manifest pin (`railway service source connect`, the `serviceConnect` mutation — which a project token cannot authorize) then redeploys. Note the blast radius: a workspace token can mutate any project in the workspace, so it is never the default child credential. The CLI prefers `RAILWAY_TOKEN` when both are set, so the train drops the project token when a workspace token is present.

The root runtime is unchanged and remains the advanced image-setting train — image job → digest handover → post-publish smoke → Railway pinned to the digest; it never repoints. Child deploys need no mechanical change from the single-train split (#575): a child's platform pin resolves through the published release manifest exactly as before, and the root's release-conditional version tags are what keep those pins stable.

All three take a `working_directory` input (default `.`): the directory from which the child repo's standard scripts are valid. The workflows never assume `packages/`, `host/`, or any fixed layout — where the app root lives is the child repo's business. The deploy workflows also take a `storage_origin` input (default `https://upload.everything.dev`) — consumers self-hosting `apps/upload` point at their own service by passing the input or setting a `BOS_STORAGE_ORIGIN` repository variable, no template fork needed.

**Prerequisite:** the parent repo's Actions settings must allow these workflows to be accessed from other repositories (Settings → Actions → General → Access).

**Branch protection / required checks:** point the child repo's rule at `Lint and Type Check` — the gate job the `ci.yml` template ships after the reusable call. GitHub names reusable-workflow jobs `<caller> / <callee>` (here `CI / Lint, typecheck, and test`) and the caller cannot override the callee half, so requiring that context couples the merge gate to the upstream callee's display name: an upstream rename breaks every child's merge gate silently, with nothing notifying the children. The gate job is child-owned and slash-free, so it is immune to upstream renames. A reusable job cannot take caller jobs in `needs`, which is why the gate lives in the child's `ci.yml` rather than in `consumer-ci.yml`. Child repos that want the tiered pattern can follow the parent's: vital-plane PR CI with an umbrella required check, no `push` CI trigger, the full regression matrix gated inside the release train, and deploy/release workflows gating on push (tip + relevance).

Two related caveats the template already handles:
- `paths-ignore` is deliberately absent from the `pull_request` trigger — a paths-ignored PR never runs CI, so the required check is never reported and docs-only PRs are permanently blocked once branch protection is on. `push` keeps `paths-ignore` (it gates Deploy via `workflow_run`).
- The gate uses `if: always()`: a plain `needs`-skip would report the gate as "skipped" instead of failed when the CI call fails, which some branch-protection configurations treat as non-blocking. With `always()`, a failed or skipped `ci` job fails the gate explicitly.

**Pinning:** the framework's reusable-workflow wrappers are `@main` in the template source, but children never track `main` — when a release manifest resolves, `applyReleaseRefs` (ADR 0034 pt 4) rewrites the framework's own wrapper refs to the resolved release tag (`@v<version>`) at content-build time, so a child's wrappers pin the release it upgraded to; third-party `@main` actions are deliberately untouched.

## Required secrets

| Secret | Workflow | Purpose |
|--------|----------|---------|
| `NEAR_PRIVATE_KEY` | Deploy | Signs the FastKV config publish |
| `NEAR_TESTNET_PRIVATE_KEY` | Staging | Signs the staging FastKV config publish |
| `BOS_STORAGE_API_KEY` | Deploy, Staging | Bundle upload to the R2-backed storage — a scoped deploy key (`bos login --key`); staging with a distinct staging domain mints its own via `--env staging` and stores it as `BOS_STAGING_STORAGE_API_KEY` |
| `RAILWAY_TOKEN` | Deploy | Production Railway deploy — optional for consumer repos: without it the Railway leg soft-skips and the deploy still exits green. Project-scoped — covers the child's `redeploy`-only default tier |
| `RAILWAY_API_TOKEN` | consumer-deploy, consumer-staging | Workspace-scoped Railway token — **opt-in** pin-following for children (the `service source connect` repoint); pair with the `RAILWAY_PROJECT_ID` / `RAILWAY_ENVIRONMENT_ID` **repo vars**. Never the default child credential (workspace-wide blast radius) |
| `RAILWAY_STAGING_TOKEN` | Staging | Staging Railway deploy — same optional-for-consumers semantics |
