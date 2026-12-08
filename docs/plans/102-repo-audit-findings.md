# 102 — Repo audit findings: dead concepts, orphaned scripts, stale claims, benefit-prose (#1327)

**Status:** TODO · **Written against:** main @ 2026-12-08 worktree · **Priority:** P2

Audit for issue #1327 (repo-wide dead-concept sweep), **absorbing the two still-unique
passes of issue #738** (scaffold copy-paste drift + template double-sourcing — #738's
stale-comment pass overlaps #1327 class 2 and is folded into it). Per-issue triage:
partial findings may need cross-posting to their owning issues — see
[Cross-posting](#cross-posting).

Re-verify premises before executing; each finding cites its evidence so a stale one
dies cheaply.

## Method

- Env knobs: full `process.env.[A-Z_]*` inventory over `packages/*/src`, `host/src`,
  `api/src`, `plugins/*/src`, `scripts/` (≈90 distinct names), each cross-referenced
  against setters in `Dockerfile*`, `.github/workflows/*`, `.env.example`, host/CLI
  spawn envs, regression harnesses, docs, and test fixtures.
- Scripts: every `scripts/*` file referenced from package.json scripts, workflows,
  Dockerfiles, docs, skills; headers checked against actual invocations.
- Exports: every `packages/*/package.json` exports entry resolved to its source file
  (all resolve today; the guard gap is finding K4).
- Claim words (`never implicit`, `operator opt-in`, `survives as`, `remains as`,
  `for now`, `legacy`, `deprecated`, `deliberately`, `copied verbatim`, `temporary`)
  over `packages/*/src`, `host/src`, `scripts/`, `docs/book`, `docs/adr`,
  `GLOSSARY.md` — each hit read against its code path.
- Benefit-prose shapes (`never touches`, `so that adding`, `never needs`, …) over the
  deep trees.

**Already done — do not re-report:** the `BOS_BUNDLE_DIR` self-contained tier and the
`BOS_BUNDLE_CACHE_DIR` knob were removed end-to-end on 2026-12-03, with dated status
amendments in ADRs 0011, 0020, 0021 (`.changeset/remove-self-contained-bundle-tier.md`;
ADR 0011:4-5). That is the template for ADR-overturning removals in this report. The
`bundle-cache.ts` "never implicit / two entrances" comment and the Dockerfile
single-sample boot assert are also already fixed (one-entrance comment at
`packages/everything-dev/src/services/registry/bundle-cache.ts:4-12`; exhaustive
`verifyRuntimeImports` wired at `Dockerfile:83-85`).

## Findings — remove

### R1. `scripts/version-only-diff.mjs` is orphaned; its env knob's only setter is its own test

- `scripts/version-only-diff.mjs:8` — usage header; `:21` reads
  `VERSION_DIFF_REPO_ROOT`.
- Dead consumer: **none.** No workflow, package.json script, Dockerfile, or doc
  invokes it. The changeset that announced it
  (`.changeset/release-sequence-hardening.md:5`) claims "the changesets version PR
  fast-paths its CI … (`scripts/version-only-diff.mjs`)" — but the fast path that
  actually shipped is a branch-name check, `scripts/detect-changes.mjs:139-143`
  (`changeset-release/` prefix → `version=true`), wired at `.github/workflows/ci.yml:44-93`.
  The script's only exerciser is its own unit test
  (`packages/everything-dev/tests/unit/version-only-diff.test.ts:7,48`), which is also
  the only setter of `VERSION_DIFF_REPO_ROOT` — the exact BOS_BUNDLE_DIR signature:
  read by code, set by nobody outside its fixture.
- Stale record: `docs/plans/test-ledger-audit-unit-2026-12.md:161` rows it **KEEP**
  ("real git, real script, zero mocks") — the ledger audited test quality, not wiring.
- **Action:** delete the script + its test; note the correction on the ledger row
  (plans README "Retired" is not needed — one row edit suffices). No changeset (no
  published-package surface).

### R2. Dead `cacheDir` parameter chain left behind by the bundle-cache amendment

- `packages/everything-dev/src/services/registry/bundle-cache.ts:14,22,40,50,64`
  (`cacheDir` input on `bundleCacheRoot`/`bundleCachePath`/`readBundleCache`/
  `writeBundleCache`) → `packages/everything-dev/src/services/federation/service.ts:63,87,114,133,144`
  (`installIntegrityFetchHook` options → `HostPluginRuntimeOptions.cacheDir`).
- Dead consumer: both production callers omit it — `host/src/services/plugins.ts:799-810`
  and `packages/everything-dev/src/cli/main.ts:121` pass only `integrityRegistry` —
  so the cache root is always the implicit `cwd/.bos/bundle-cache`, exactly the
  "implicit root" the 2026-12-03 amendment records. The knob that used to feed the
  parameter (`BOS_BUNDLE_CACHE_DIR`) is gone; this is its unremoved plumbing.
- **Action:** delete the `cacheDir` parameter at all five sites (internal surface;
  nothing outside the package imports these symbols). Not ADR-overturning — it
  *finishes* the already-dated ADR 0011/0021 amendment.

### R3. ADR 0021 decision 5 still presents the removed `BOS_BUNDLE_CACHE_DIR` as live

- `docs/adr/0021-universal-runtime-image.md:64-68` — "…so `BOS_BUNDLE_CACHE_DIR` is
  an operator opt-in." The knob has zero readers since 2026-12-03 (verified repo-wide);
  an operator following the body text sets a no-op variable. The status line (lines
  4-7) is amended correctly; the decision body contradicts it.
- **Action:** one-sentence body correction citing the amendment date ("amended
  2026-12-03: the knob was removed with the tier; the cache is implicit-only under
  the federation loader's pin-checked write-through"). Docs-only; aligns the body
  with the amended status — not a new ADR decision.

## Findings — condense

### C1. ADR 0018 residual "for now" paragraph is superseded

- `docs/adr/0018-session-single-owner.md:96-100` — "`bun run build` / `bun run deploy`
  is the only supported build path" (bun-era; the repo trains on `pnpm run build` /
  `bos deploy`) and "`everything-dev/ui/api` remains per-remote-bundled for now …
  pending the framework-export ticket" — the framework export shipped
  (`packages/everything-dev/src/api/auth-middleware.ts`; the retired-plans ledger rows
  003/006 record the consolidation).
- **Action:** strike the superseded bullet or append a dated "superseded — see
  `everything-dev/api` and ADR-drift" note. Body text, no status change.

### C2. Stale usage header: `scripts/resolve-workspace-refs.ts`

- `scripts/resolve-workspace-refs.ts:1` — `#!/usr/bin/env bun`, while the only caller
  runs `node --import tsx` (`Dockerfile:73`). Same class the issue fixed for
  `prune-runtime-node-modules.ts`.
- **Action:** shebang → `#!/usr/bin/env node` (or drop it; it is never invoked
  directly).

### C3. Tombstone assertions for the retired `BOS_DEV_SHELL` name

- `packages/everything-dev/tests/unit/dev-static-slots.test.ts:99,102` — assert
  `BOS_DEV_SHELL` is *absent* from descriptors. The rename to `BOS_DEV_STATIC` is
  recorded in the CHANGELOG (`packages/every-plugin/CHANGELOG.md:14`); asserting an
  old name's absence guards nothing reachable.
- **Action:** delete the two assertions with the test.

### C4. Quiet-spawn snippet duplicated across scaffold flows (#738 pass 1 residual)

- `env: { ...process.env, BOS_NO_BANNER: "1" }` + piped stdio repeated at
  `packages/everything-dev/src/services/scaffold/init.ts:1261`, `init.ts:1361`,
  `upgrade.ts:457`, `upgrade-realign.ts:84`. Minor, but it is the one live
  copy-paste block left in the scaffold flows (see the #738 sections below).
- **Action:** one `runBosQuiet()` helper beside the other scaffold spawn helpers.
  Behavior-identical; bundle with the next scaffold-touching PR if alone is too small.

## Findings — keep-with-note

### K1. `BOS_STAGE_ROUTING` — zero setters, no documented home

- Read at `host/src/services/stage-routing.ts:17`; only setter is its unit test
  (`host/tests/unit/stage-routing.test.ts:82-91`); documented only in
  `.changeset/hosting-stages.md:12` / CHANGELOG. No ADR, no book chapter, no
  `.env.example` entry.
- Verdict: **keep** — unlike `BOS_BUNDLE_DIR` it overrides live behavior with a safe
  auto default (Fly env auto-detect at `stage-routing.ts:20`), and forcing
  redirect-vs-replay is a legitimate substrate-debugging override.
- Note/decision needed: give it a documented home (the hosting chapter or the ADR
  0035 follow-up) **or** remove end-to-end. If removed, that is an
  ADR-adjacent capability removal → ship a **dated ADR status amendment** on the
  hosting ADR, per the 2026-12-03 pattern (ADRs 0011/0020/0021).

### K2. `BOS_ENSURE_ALLOW_NETWORK` — zero setters, flag twin exists

- Read at `scripts/ensure-effect-toolchain.mjs:120-122` as the network-repair escape
  hatch parallel to `--as-prepare` (which `prepare` passes). No setter anywhere.
- Verdict: **keep** as the operator's local-repair switch; the note is that it is
  undocumented — one line in the setup docs or delete in favor of the flag.

### K3. `SENTINEL_ACCOUNT` / `SENTINEL_GATEWAY` / `SENTINEL_STALENESS_DAYS`

- Zero CI setters (the nightly uses production defaults), but documented as
  overridables in the script header (`scripts/registry-sentinel.mts:7-9`) and the
  script is wired (`.github/workflows/backcompat-nightly.yml:27,56`).
- Verdict: **keep** — documented, wired escape hatches.

### K4. Public-surface existence guard covers only `everything-dev`

- `packages/everything-dev/tests/unit/public-surface.test.ts` asserts export targets
  exist; `every-plugin` and `better-near-auth` have no equivalent. This audit ran the
  check manually across all three packages — every export resolves today — so the gap
  is a missing guard, not a live break.
- Verdict: **keep the finding open** until the pattern is extended (small PR) or the
  gap is accepted in the testing doctrine.

### K5. Host-side operator knobs documented at point-of-read

- `CSP_STRICT` (`host/src/middleware/security.ts:282`), `BOS_CLIENT_IP_HEADER`
  (self-documenting warning at `host/src/middleware/security.ts:130`), `DB_SSL_REJECT_UNAUTHORIZED`
  (`packages/everything-dev/src/db/driver.ts:115-132`), `BOS_SNAPSHOT_WATCH_INTERVAL_MS`
  (`host/src/services/snapshot-watch.ts:29`), the `DB_*`/`RATE_LIMIT_*`/timeout
  families: all read-with-default, unset by default, no `.env.example` entries.
- Verdict: **keep** — these are genuine operator tunables with discoverable
  point-of-read documentation; `.env.example`'s "Operator flags" section need not
  enumerate them. No action.

## Issue #738 pass 1 — scaffold copy-paste drift (absorbed)

Pairs examined across `init.ts`, `sync.ts`, `upgrade.ts`, `upgrade-migration.ts`,
`init-flow.ts` (4,532 lines total):

| Block | Status | Evidence |
|---|---|---|
| Authored-config reading | Consolidated | both flows read through the shared resolution funnel; no parallel parser found |
| Workspace enumeration | Consolidated | `readWorkspaceCatalog` (`services/workspace/catalog`) shared by `sync.ts:21,396`, `upgrade.ts:14,121`, `upgrade-packages.ts:9,220` |
| Catalog-chain resolution | Consolidated | `resolveCatalogChainSource` shared; init's two call sites (`init.ts:1084,1479`) are uses, not copies |
| Env-file writing | Consolidated | no env writer in the flows — `bos dev` creates `.env` (`init.ts:1729`); `.env.example` is template-copied |
| Config→app-form conversion | Consolidated | `convertChildConfigToAppForm` defined once (`init.ts:491`), reused by `init-flow.ts:416,481` |
| Package-manifest normalization | Diverged-by-design | `init.ts:1509 resolveWorkspaceRefs` (child tree, catalog refs preserved, `host` dep stripped) vs `scripts/resolve-workspace-refs.ts` (framework tree, `excludeFrameworkWorkspaces`) — same core `normalizePackageManifestsInTree`, intentionally different options; the `workspace-packages.ts:30` KEEP comment records the deliberate split |
| Quiet child spawn | **Duplicated** | → finding C4 |

Verdict: the great consolidation already happened; the only actionable residue is C4.
#738's premise ("near-identical logic blocks … that started as copies") is now
largely historical.

## Issue #738 pass 3 — template double-sourcing (absorbed)

- **Workflows:** `.github/templates/workflows/{ci,ci-child,deploy,staging}.yml` are
  the single source — init maps them to destinations (`init.ts:375-378`), sync reads
  back from the template path (`sync.ts:297-309,388-448`), ownership follows the same
  mapping (`ownership.ts:33-36`). **No workflow YAML is hardcoded inline** in
  `services/scaffold/*` (searched for `runs-on`, `uses: actions/`, `on:` shapes).
- **API shell:** `.github/templates/api/**` is copied verbatim at init
  (`init.ts:184-187,375`); no inline duplicate.
- **every-plugin stub factories vs `ui/src`:** `packages/every-plugin/src/build/ui/stubs.ts`
  emits `*.gen.*` files (gitignored, regenerated, header-marked GENERATED); the
  authored seams (`src/router.tsx`, `src/app.ts`, `styles.css`) are scaffolded once
  and imported by the stubs — complementary, not duplicated.
- Verdict: **no findings.** The double-sourcing risk #738 feared does not exist
  today; the ownership mapping in `ownership.ts` is the guard that keeps it that way.

## Tests with no subject (class 6 result)

- The staged-tier precedent is already removed
  (`.changeset/remove-self-contained-bundle-tier.md:5` — the regression fixture boots
  over HTTP like production). No `BOS_BUNDLE_DIR`/staged fixtures remain.
- The one fixture-with-unreachable-subject found is
  `version-only-diff.test.ts` (its subject is the orphaned R1 script) — folded into R1.
- `host/tests/unit/stage-routing.test.ts` exercises live code (K1 keeps it).
- Sampling covered host unit/integration, everything-dev unit, and the regression
  harness envs; no other unreachable-scenario fixtures surfaced.

## Cross-posting

Per-issue triage, post links from these findings to their owners:

- **#738** — link the two absorbed sections above (pass 1 verdict: consolidated,
  C4 residual; pass 3 verdict: no double-sourcing); the ticket can close with this
  report as its `07-findings.md` equivalent.
- **test-ledger-audit (unit, 2026-12)** — the version-only-diff KEEP row correction
  rides R1.
- **ADR 0018/0021** — C1 and R3 are body-text alignments; no new ADR process needed,
  but the edits should note today's date.

## Proposed sequencing — small removal PRs

| Unit | PR | Closes | Notes |
|---|---|---|---|
| 1 | `chore: remove orphaned version-only-diff script` | R1 | script + test + `VERSION_DIFF_REPO_ROOT` + ledger-row note; no changeset |
| 2 | `chore: finish the bundle-cache amendment — drop the dead cacheDir chain` | R2, R3 | dead parameter at 5 sites + the ADR 0021 body sentence; one theme (finishing 2026-12-03); public-surface snapshots unaffected (internal symbols) |
| 3 | `docs: align ADR bodies with shipped state; fix script shebang` | C1, C2 | docs + one-line script header; zero behavior |
| 4 | `chore: trim tombstone test + dedupe quiet spawn` | C3, C4 | test-file edit + one scaffold helper; run the everything-dev unit suite |
| 5 | decision-gated | K1, K2 | only after a team decision: document the two knobs' homes, or remove `BOS_STAGE_ROUTING` end-to-end **with a dated hosting-ADR status amendment** |
| 6 | optional | K4 | extend the public-surface existence guard to `every-plugin` + `better-near-auth` |

Units 1–4 are independent; none touches behavior. Unit 5 needs a decision before
code; unit 6 is additive and can ride anytime.
