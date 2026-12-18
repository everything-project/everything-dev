# Plan 118: Regression suites pin only the framework — scope cut + nightly swap

> **2026-12-17 — partial supersession**: the browser-spec half below (Step 1) was
> refined and landed by [ADR 0083](../adr/0083-regression-specs-pin-mechanics.md)
> (issue #1787): specs carrying framework contracts were **rewritten** to the
> mechanics/journeys contract rather than deleted — `mobile-native` keeps the
> framework document contract, `deploys` keeps the owner-gated rollback arc,
> `docs-plugin` keeps its composed navigation journeys, and `route-explorer`'s
> route enumeration was replaced with map-derived class sampling. Steps 2–6
> (playwright projections, Go script routing, churn wiring into the nightly dev
> plane) remain open.
>
> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 4e01e0d15..HEAD -- tests/regression package.json .github/workflows`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (workflow + Go test-gating changes; mitigation via explicit per-step verification)
- **Depends on**: none
- **Category**: tests
- **Planned at**: commit `4e01e0d15`, 2026-12-16
- **Audit origin**: tests/regression matrix audit (2026-12-16 session); scope directive from the maintainer

## Why this matters

Two decisions, one plan.

**Scope decision (maintainer, 2026-12-16):** the regression, integration, and
Playwright suites exist to pin the **framework** — host loading ui, ui using the
api, auth-plugin surfaces (login, device connections, api keys, organizations
switcher), theme/CSS application, nested plugin ui rendering, SSR, remote
components import, module federation/plugin-client machinery, and runtime ui
remote swapping. **Plugins own their own feature tests**; the framework suite
does not carry votes/proposals/docs/deploys-console/mobile-design journeys.
Business logic and design are the plugins' and the app's to test.

**Matrix decision (audit evidence):** ~60% of nightly test executions are
mode-blind duplicates. The backcompat browser leg runs all specs (~96) with no
`testMatch` (`tests/regression/browser/playwright.config.mjs:100`) — the same
set start:ssr already ran. The HTTP Go suite runs `go test ./...` identically in
dev, start, and backcompat legs (`package.json:66,70,71`); mode only affects log
filenames and readiness timeouts. Meanwhile the four genuinely unique
dev-machinery journey tests — `TestUiChurnSwap` ("the money test", epic #473),
`TestTrainBuildUnderSsrTraffic` (#940), `TestPluginChurnAdopt` (#942),
`TestApiChurnAdopt` (#1032) — are **skipped in every CI leg** because no
workflow sets `BOS_FIXTURE_CHURN` (verified by grep across `.github/`). The
nightly dev and backcompat planes have been red 2026-12-14..16; a smaller,
distinct-evidence surface shrinks the red area too.

## Current state

- `tests/regression/browser/playwright.config.mjs:63-101` — projects:
  - `start:ssr` (line 64-68): **no testMatch** → runs every spec file.
  - `start:csr` (70-82): explicit 5-spec testMatch (variant-sensitive subset).
  - `dev:ssr` (84-95): smoke testMatch (4 specs incl. `dev-ssr-hydration.spec.ts`).
  - `dev:csr` (97-99): 2 specs.
  - `backcompat` (100): **no testMatch** → runs every spec file.
- `tests/regression/browser/specs/` — 27 spec files. Framework/auth keep-set:
  `api-client` (ui→api pattern; uses the seeded Thing only as a fixture),
  `api-key-auth`, `app-load`, `auth-redirect`, `composition-map`,
  `csr-compose`, `csr-guarded-reload`, `dev-ssr-hydration`, `device-link`,
  `entry-surfaces`, `error-boundary`, `host-surface`, `logout`,
  `not-found`, `org-switcher`, `plugin-chunk-laziness`, `route-explorer`,
  `settings-api-keys`, `ssr-compose`, `ssr-session`, `theme`, `ui-facade`,
  `update-banner`. Out-of-scope (this plan deletes them here and files transfer
  tickets): `deploys-console`, `deploys`, `docs-plugin`, `mobile-native`.
- `tests/regression/http/*.go` — all stack tests live in the **root package**
  (`package regression`, e.g. `swap_test.go:1`, `boot_test.go:1`); the harness
  unit tests live in `internal/regtest` (`readiness_test.go`:
  `TestWaitForReadyRecordsReadiness` — pure httptest + `t.Setenv`;
  `script_test.go` — 3 `scriptForMode` tests). `go test ./...` in the scripts
  runs both packages, so four stack-free harness tests boot nothing but run
  inside every stack leg.
- `tests/regression/http/swap_test.go:18-25` — `TestUiChurnSwap` skips unless
  `BOS_FIXTURE_CHURN=1` **and** `ssrMode()`; same pattern gates
  `TestTrainBuildUnderSsrTraffic` (`train_swap_test.go:18-23`),
  `TestPluginChurnAdopt` and `TestApiChurnAdopt`
  (`plugin_churn_test.go:28-30, 157-159`). `ssrMode()` is defined at
  `bench_test.go:128-134` (true for `dev`, `dev:ssr`, `start:ssr`).
- `package.json:55-71` — regression scripts. Key ones:
  - `"test:regression:unit": "node --test tests/regression/lib/*.test.mjs"`
  - `"test:regression:http:dev": "REGRESSION_MODE=dev:ssr sh -lc 'cd tests/regression/http && go test ./... -count=1 -v -timeout 10m'"`
  - `"test:regression:http:start": "... go test ./... -count=1 -v -timeout 20m"`
  - `"test:regression:http:backcompat": "... go test ./... -count=1 -v -timeout 10m"`
  - `"test:regression:http:churn:dev": "BOS_FIXTURE_CHURN=1 BOS_LOG_LEVEL=debug pnpm run test:regression:http:dev"` — **chains through http:dev**; any `-run` filter added to http:dev leaks into churn.
  - `"test:regression:browser:dev:ssr"` / `:dev:csr` / `:start:ssr` / `:start:csr` / `:backcompat` — playwright per-project invocations.
- `.github/workflows/regression-full.yml` — root-only; consumed by the release
  gate (`tier: release` = start + unit + init planes) and the nightly
  (`tier: nightly` adds dev + framework planes). The dev plane job (lines
  250-311) runs `pnpm run test:regression:dev` (http:dev + browser dev:ssr +
  dev:csr). The unit-backcompat plane (179-248) runs `test:regression:unit`
  then, nightly-only, `test:regression:backcompat`.
- `docs/agents/guarantees.md` — the ledger. Relevant rows cite browser specs:
  "Auth" (line 42) cites `auth-redirect, logout, device-link, settings-api-keys`
  (all kept); "Composes and boots" (line 43) cites
  `ssr-compose/csr-compose/dev-ssr-hydration` (all kept). No row cites
  `deploys-console`, `deploys`, `docs-plugin`, or `mobile-native`.
- Workflows in `.github/workflows/` carry the `FRAMEWORK-OWNED` header; this
  repository is the framework home, so editing them here is the source of truth
  (children receive them via sync).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Playwright project list dry-run | `pnpm exec playwright test -c tests/regression/browser/playwright.config.mjs --list --project=start:ssr` | prints the kept-set spec count |
| Go suite compile check | `sh -lc 'cd tests/regression/http && go vet .'` | exit 0 |
| Go root package only | `sh -lc 'cd tests/regression/http && go test . -count=1 -timeout 30m'` | boots a stack, suite passes |
| Go harness package | `sh -lc 'cd tests/regression/http && go test ./internal/regtest -count=1'` | passes without booting a stack |
| Browser smoke leg | `pnpm run test:regression:browser:smoke` | app-load spec passes |
| Lint workflows | actionlint per ci.yml's `workflows-lint` job (local: `bash <(curl -fsSL https://raw.githubusercontent.com/rhysd/actionlint/main/... )` is overkill — at minimum validate YAML: `pnpm exec js-yaml .github/workflows/regression-full.yml > /dev/null` or rely on CI) | YAML parses |

A full local start-ssr browser leg is possible (`pnpm run
test:regression:browser:start:ssr`) but needs docker; if unavailable, rely on
`--list` counts + CI.

## Scope

**In scope** (the only files you should modify):
- `tests/regression/browser/playwright.config.mjs`
- `tests/regression/browser/specs/deploys-console.spec.ts` (delete)
- `tests/regression/browser/specs/deploys.spec.ts` (delete)
- `tests/regression/browser/specs/docs-plugin.spec.ts` (delete)
- `tests/regression/browser/specs/mobile-native.spec.ts` (delete)
- `package.json` (regression scripts only)
- `.github/workflows/regression-full.yml` (dev plane churn wiring)

**Out of scope** (do NOT touch):
- Any spec in the keep-set — even if it looks duplicative (consolidation is
  plan 121's job).
- `tests/regression/http/*_test.go` test bodies — the Go changes are script
  `-run` filters and script routing only; no test is edited or deleted here.
  (The churn tests stay exactly as they are.)
- `.github/workflows/ci.yml`, `release.yml`, `deploy.yml`, `backcompat-nightly.yml`
  — the tier routing is already correct; only regression-full.yml's dev plane
  changes.
- `docs/agents/guarantees.md` — no cited row changes under this plan (verify in
  Step 0). If a verification shows otherwise, STOP.

## Git workflow

- Branch: `advisor/118-framework-only-regression-scope`
- Commit style (match repo): `test(regression): <imperative> (#<issue or PR>)` —
  e.g. `test(regression): cut the backcompat browser leg to the published-chain subset`
- Commit per step. Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 0: Ledger gate

Run `grep -nE 'deploys-console|deploys\.spec|docs-plugin|mobile-native' docs/agents/guarantees.md` —
expect **no matches**. Run
`grep -rn 'dev-ssr-hydration' docs/agents/guarantees.md` — expect exactly the
"Composes and boots" row citing it (kept — no edit).

**Verify**: both greps behave as stated, else STOP.

### Step 1: Delete the four out-of-scope specs

Delete `deploys-console.spec.ts`, `deploys.spec.ts`, `docs-plugin.spec.ts`,
`mobile-native.spec.ts` under `tests/regression/browser/specs/`. These pin
plugin/product/design journeys (deploys console UX, docs-plugin rendering,
mobile design behavior), not framework composition. Transfer tickets are filed
separately (see Maintenance notes).

**Verify**: `ls tests/regression/browser/specs/ | wc -l` → 23 (was 27);
`pnpm exec playwright test -c tests/regression/browser/playwright.config.mjs --list --project=start:ssr`
succeeds with no "file not found" errors.

### Step 2: Give start:ssr and backcompat explicit projections

In `tests/regression/browser/playwright.config.mjs`:

- `start:ssr` — keep it the full framework suite but exclude the one
  spec whose charter is dev-smoke-only: add
  `testIgnore: ["specs/dev-ssr-hydration.spec.ts"]`.
  Rationale: its header (`dev-ssr-hydration.spec.ts:5-8`) says it exists to
  give the dev:ssr smoke tier its one SSR page; on start:ssr the same
  root-hydration assertion is subsumed by `ssr-compose.spec.ts` and the Go
  boot gate (`boot_test.go:65-76`).
- `backcompat` — add an explicit `testMatch` limited to the published-chain
  contract: `["specs/ssr-compose.spec.ts", "specs/csr-compose.spec.ts",
  "specs/auth-redirect.spec.ts", "specs/app-load.spec.ts"]`
  (~14 tests). The plane's charter (regression-full.yml:229-232) is "the
  source-tip host and auth consume the published UI, API, and plugin bundles" —
  these four journeys pin that composition + auth redirect + boot shape.
- Add a comment above the projects array: specs not listed in any project's
  testMatch automatically join start:ssr; new specs must be added deliberately.

**Verify**:
`pnpm exec playwright test -c tests/regression/browser/playwright.config.mjs --list --project=backcompat`
→ 4 files; `--list --project=start:ssr` → 22 files; `--list --project=dev:ssr`
→ unchanged (4 files).

### Step 3: Root-package-only Go runs + harness rehome (scripts)

In `package.json`, change the three stack scripts from `go test ./...` to
`go test .` so `internal/regtest`'s stack-free tests stop riding stack boots:

- `test:regression:http:dev` → `REGRESSION_MODE=dev:ssr sh -lc 'cd tests/regression/http && go test . -count=1 -v -timeout 10m'`
- `test:regression:http:start` → same substitution (timeout 20m)
- `test:regression:http:backcompat` → same substitution (timeout 10m)

Extend the unit script to own the harness tests:

- `test:regression:unit` →
  `"node --test tests/regression/lib/*.test.mjs && sh -lc 'cd tests/regression/http && go test ./internal/regtest -count=1'"`

**Verify**: `sh -lc 'cd tests/regression/http && go test ./internal/regtest -count=1'`
→ passes, no stack boot (finishes in seconds). `go vet .` exit 0.

### Step 4: Backcompat Go subset

The backcompat leg's charter is the published chain, not a second full suite.
Point the backcompat script at the boot/metadata/seed pins:

- `test:regression:http:backcompat` →
  `REGRESSION_MODE=backcompat sh -lc 'cd tests/regression/http && go test . -count=1 -v -timeout 10m -run "TestBootSurface|TestRootMetadata|TestCORSRootMetadata|TestSeedRegressionData"'`

Confirm those test names exist first:
`grep -rn "func TestBootSurface\|func TestRootMetadata\|func TestCORSRootMetadata\|func TestSeedRegressionData" tests/regression/http/`.
If any name differs, use the actual name — do not guess.

**Verify**: `REGRESSION_MODE=backcompat sh -lc 'cd tests/regression/http && go test . -count=1 -run "TestBootSurface" -timeout 10m'`
→ boots the backcompat stack, passes. (A full local backcompat leg needs the
published-chain window; CI covers it nightly.)

### Step 5: Dev leg → boot smoke; churn becomes the dev plane's http payload

Split the dev leg so the nightly dev plane runs the unique evidence:

- `test:regression:http:dev` →
  `REGRESSION_MODE=dev:ssr sh -lc 'cd tests/regression/http && go test . -count=1 -v -timeout 10m -run "TestBootSurface"'`
- `test:regression:http:churn:dev` →
  `"BOS_FIXTURE_CHURN=1 BOS_LOG_LEVEL=debug REGRESSION_MODE=dev:ssr sh -lc 'cd tests/regression/http && go test . -count=1 -v -timeout 10m -run \"TestBootSurface|TestUiChurnSwap|TestTrainBuildUnderSsrTraffic|TestPluginChurnAdopt|TestApiChurnAdopt\"'"`
  — note it now invokes `go test` **directly**, no longer chaining through
  `test:regression:http:dev`, so the boot-smoke `-run` filter cannot leak.
  TestBootSurface stays in the churn run: each churn test asserts a healthy
  baseline before churning, and it re-proves boot after the swap.

**Verify**:
`sh -lc 'cd tests/regression/http && REGRESSION_MODE=dev:ssr BOS_FIXTURE_CHURN=1 go test . -count=1 -run "TestUiChurnSwap" -timeout 15m'`
→ the money test runs end to end locally (75–90s poll loops are expected —
it is not fast). If it fails, capture whether the failure is environmental
(port contention with a running `bos dev` session — check `bos ps`) before
treating it as a code failure.

### Step 6: Wire churn into the nightly dev plane

In `.github/workflows/regression-full.yml`, dev plane job (the step that runs
`pnpm run test:regression:dev`): change the env block to add
`BOS_FIXTURE_CHURN: "1"`, and change the run to
`pnpm run test:regression:dev:ssr` (http churn + browser dev:ssr) **plus**
`pnpm run test:regression:browser:dev:csr` — i.e. replace the single
`test:regression:dev` call with:

```yaml
      - name: Run the dev plane (http churn + browser dev smoke)
        run: |
          pnpm run test:regression:dev:ssr
          pnpm run test:regression:browser:dev:csr
```

(`test:regression:dev:ssr` = `test:regression:http:dev && test:regression:browser:dev:ssr`
at `package.json:78` — with Step 5 in place, its http half is the churn run.
If the chained definition makes the http leg run boot-smoke instead of churn,
invoke the two scripts explicitly instead:
`pnpm run test:regression:http:churn:dev && pnpm run test:regression:browser:dev:ssr` —
prefer the explicit form; delete the ambiguity.)

Update the dev plane's job `name:`/comment to say it pins the dev-adopt churn
contract (#473/#940/#942/#1032) + dev smoke. The release tier is unaffected:
it never runs the dev plane.

**Verify**: `actionlint` if available; otherwise YAML-parse the file and
visually confirm the step. The nightly exercises it; the first post-merge
nightly must show `TestUiChurnSwap` executed (not skipped) — note this in the
PR body as a follow-up check.

### Step 7: Local smoke of the touched legs

Run, in order (each independent):

1. `pnpm run test:regression:unit` → lib + regtest harness pass.
2. `pnpm run test:regression:browser:smoke` → app-load passes (boots a dev
   stack; needs ports 4100+ free — `bos ps` first).
3. `pnpm run test:regression:http:dev` → boot smoke only; completes in a few
   minutes, not ten.

**Verify**: all three exit 0.

## Test plan

No new tests. The plan changes what runs, not what asserts. The churn tests
themselves (swap_test.go, train_swap_test.go, plugin_churn_test.go) are the
pre-existing, verified acceptance tests this plan promotes into CI.

## Done criteria

- [ ] `ls tests/regression/browser/specs/ | wc -l` → 23
- [ ] `--list` counts: start:ssr 22 files, backcompat 4 files, dev:ssr 4, dev:csr 2
- [ ] `grep -n './...' package.json` → no regression http scripts use `./...`
- [ ] `grep -n 'BOS_FIXTURE_CHURN' .github/workflows/regression-full.yml` → 1 match (dev plane env)
- [ ] `grep -rn 'func TestUiChurnSwap' tests/regression/http/swap_test.go` → present, unmodified
- [ ] `pnpm run test:regression:unit` exits 0 (now includes the regtest harness)
- [ ] No files outside the in-scope list modified (`git status`)
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- Step 0's ledger grep finds a row citing a spec this plan deletes — the row
  needs a maintainer decision first.
- Any keep-set spec imports a deleted spec's helper in a way that breaks
  compilation — report which; do not refactor helpers here.
- The churn money test fails locally for reasons that are not obviously
  environmental — do not tune its poll loops; report.
- `regression-full.yml`'s dev plane has drifted (job renamed, env block moved)
  so the edit anchor is gone.

## Maintenance notes

- **First nightly after merge** is the real gate: confirm in Actions that the
  dev plane ran `TestUiChurnSwap` (grep the job log for its output) and that
  backcompat's browser leg shows ~14 tests.
- **Follow-up tickets (filed separately):** plugin-owned test lanes with
  "steps" (framework feature so plugins like votes/proposals/docs run their own
  suites in isolated lanes); per-plugin test ownership transfers for the four
  deleted journeys; nightly red triage (dev + unit planes red 2026-12-14..16 —
  the backcompat boot failures are recorded in testing.md's tier table since
  Nov-08..12; triage before attributing redness to this plan's changes).
- **Reviewer scrutiny:** the backcompat `testMatch` list — it defines what
  "the published chain works" means; adding to it is a guarantee decision, not
  a test detail.
- The audit's remaining matrix finding — six mode-blind browser specs riding
  3-5 legs — is largely dissolved by Steps 1-2; if a future spec needs
  multi-leg presence, follow the config comment added in Step 2.
