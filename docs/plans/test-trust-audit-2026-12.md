# Test-suite trust audit — 2026-12

Trigger: #1384 (port-race flake), #1383 (InitBoot.tla), #1375 (formal verification program).
All three are the same question: **what does a green check mean?** This audit ran the whole
suite (host, packages/*, api, plugins, ui, tests/regression) through the three lenses the
issues define. File:line evidence throughout; paths relative to repo root.

## The theme, stated once

1. **Infrastructure that lies by timing** (#1384) — resources allocated probe-then-close,
   waits clock-scoped instead of event-scoped, conflicts surfacing as timeouts instead of
   named failures.
2. **Tests that sample what a model could exclude** (#1383) — hand-enumerated interleavings
   of state-machine protocols prove an interleaving is *possible*, never that it's
   *excluded*; the existing TLA+ specs already found bugs the sampled tests cannot reach.
3. **Assertions conditioned on mocks of our own code** (#1375 / #1369) — 153 own-module
   mock sites across the suite; most are legitimate seam isolation, a minority duplicate
   real-stack coverage or (worst) define the expected behavior themselves.

## A. Flake-by-construction (#1384 class)

### The helper is not the problem — the pattern is

`host/tests/helpers/ports.ts:3-23` probe-then-close is the known instance. `host`
carries the structural mitigation (`host/vitest.config.ts:11-14`, `fileParallelism: false`
+ KEEP comment). The **open flank is `packages/everything-dev`, which runs parallel and
per-PR with three un-mitigated clones of the same race**:

| Location | Pattern | Window |
|---|---|---|
| `packages/everything-dev/tests/unit/dev-session.test.ts:187-193` | inline probe-then-close; bind only at `:469` inside one test | **seconds-long** — worse than #1384 |
| `packages/everything-dev/tests/unit/dev-session-adopt.test.ts:28-36` | `grabPort()` handed to a spawned child (`tests/fixtures/fake-plugin-service.mjs:21`) | spawn latency widens the window |
| `packages/everything-dev/tests/unit/dev-session-processes.test.ts:38-53` | 3 probes per test × 5 tests, each to spawned children | worst multiplicity |

The fixtures behind all three (`tests/fixtures/fake-service.mjs:37-39`,
`fake-plugin-service.mjs:21-23`) call `server.listen(port, cb)` with **no error listener** —
on EADDRINUSE the child crashes, the parent never learns except via readiness deadline:
the exact #1384 symptom shape (uncaught exception → 10s hook timeout).

**Random-pick-then-bind siblings** (no probe at all, pre-echoed as latent flakes in
`docs/plans/016-test-helpers.md:25,29`):
- `plugins/_template/tests/setup.ts:38` — `3000 + random*1000`, overlaps dev servers
  (3001-3003), no retry.
- `plugins/agent-connect/tests/setup.ts:57` — identical clone.

**Never-settling listen promises** (no reject path; conflict hangs the hook instead of
failing it): `packages/everything-dev/tests/integration/platform-upgrade-e2e.test.ts:523,801,1218`,
`tests/integration/child-upgrade-realign.test.ts:66`,
`plugins/agent-connect/tests/integration/agent-connect.test.ts:364`.

**No retry anywhere:** zero EADDRINUSE/EEXIST retry logic exists in any test tree — every
conflict fails hard or hangs. The class manifests as #1384's timeout, not a retry storm.

**The in-repo correct pattern** to copy: `api/tests/setup.ts:72-84` (bind `0`, **keep the
server bound**, reject on error). Also healthy: `host/tests/helpers/runtime-remote.ts:310-330`
(ready + catch + env restore + rethrow).

### Time-based synchronization (per-PR, so they set the CI flake rate)

| Location | Pattern | Severity |
|---|---|---|
| `packages/everything-dev/tests/unit/dev-session.test.ts:170-172` | `awaitStartupSettled()` = fixed 2s sleep "until both phase deadlines lapse" | **high** |
| `packages/everything-dev/tests/unit/dev-session-adopt.test.ts:163-165` | fixed 2.5s settle; comment admits the race it papers over | **high** |
| `packages/everything-dev/tests/unit/process-kill.test.ts:129` | sleep 300ms then assert process-group size | medium |
| `tests/regression/browser/specs/device-link.spec.ts:95` | `waitForTimeout(2000)` then a **negative** assertion (`toHaveLength(1)`) — clock-scoped | medium (T2) |
| `tests/regression/browser/specs/error-boundary.spec.ts:23` | `waitForTimeout(2500)` before asserting zero page errors | medium (T2) |
| `tests/regression/http/*.go` fixed settles (`train_swap_test.go:29`, `plugin_churn_test.go:40…`) | assume manifest TTL + rebuild < sleep | medium (T2) |

Correct patterns already in-repo (spread them, don't touch them):
`host/tests/integration/snapshot-reconciler.test.ts:208-215` (deadline poll),
`tests/regression/lib/start-stack.mjs:13-14` (bounded retry),
`packages/everything-dev/tests/setup/hermetic-fetch.ts:12-20` (prod wait loops re-timed via env).

### Contention on shared OS resources

- `packages/everything-dev/tests/helpers/child-fixture.ts:394-412` (`killStaleBootPorts`) —
  SIGKILLs *anything* listening on 4270-4294; fixed `BOOT_PORTS`/`BOOT_PORTS_ALT` blocks
  with no disjointness guard (the Go suite has one: `tests/regression/framework/ports.go:47-55`).
- `tests/regression/lib/kill-stale-ports.mjs:24-44` — same pattern for 4100-4120.
- `tests/regression/lib/http-seed.mjs:209-218` — cookie fixtures written into repo
  `.bos/regression/`; two concurrent regression variants clobber each other.
- `tests/regression/browser/playwright.config.mjs:52-61` — `reuseExistingServer: true`
  un-stamped on dev modes: a leftover stack from a previous variant is silently reused.
- `host/tests/integration/rate-limit.test.ts:8-10` — `vi.hoisted` env pin survives the
  whole worker process for later imports.
- `packages/everything-dev/tests/unit/dev-session-processes.test.ts:231` — `afterEach`
  deletes the `BO_PID_REGISTRY_PATH` override; a future test that reads the registry before
  re-setting it silently hits the **home** registry.

## B. Scenario enumeration vs. model-checkable protocols (#1383 class)

### Five specs exist; none run in CI (verified)

`PgliteLock.tla`, `PortBlocks.tla`, `ReleaseTrain.tla`, `Registry.tla`
(`docs/plans/formal-verification/`), `RouteGraph.tla` (`docs/plans/prototypes/route-graph-formal/`).
Zero matches for `everystate`/`.tla` in `.github/workflows/`, root and workspace
`package.json`s. ADR 0067 makes re-runs a human obligation, not a gate — the program's own
foundation is unverified by its own tier rules. (#1368 is the standing ticket.)

### The model-checkable (a)-bucket, by protocol

| Protocol | Suites sampling it | Scale | Spec status |
|---|---|---|---|
| PGlite data-dir lock | `packages/everything-dev/tests/unit/db-lockfile.test.ts` | 10 scenarios | modeled; **model found a reachable double-hold (three contenders) the tests' happy two-step contend cannot express** |
| Port-block allocation | `port-allocation-kernel.test.ts`, `acquire-block.test.ts` | ~11 | modeled (`DisjointBlocks`, `PinnedIsExact`, `DriftIsAnnounced`) |
| Pid registry | `process-registry.test.ts` (23 asserts, two-writer lost-update test at `:528`) | ~23 | modeled (`Registry.tla`) |
| Dev-session lifecycle/kill/orphans | `dev-session.test.ts` (15 scripted), `dev-session-processes.test.ts` (6 real-child), `dev-session-adopt`, `process-kill` | **~45 asserts across 6 files** | spec pending (#1370) |
| Snapshot swap / serving generation | `host/tests/unit/snapshot-coordinator*`, `snapshot-watch*`, `snapshot-reconciler`, `serving-swap-under-traffic` | **~35** | spec pending (#1371) |
| Release/deploy train | `tests/integration/release-train.test.ts`, `aborted-train.test.ts` | ~15 | modeled (`SmokeBeforePromote`, `RolledBackAfterRedSmoke`) |
| Registry concurrent refresh | `plugins/registry/src/__tests__/registry.test.ts:451-628` | ~8 | uncovered |
| Route-graph precedence | `construct-precedence.test.ts` (order-independence sampled at `:255` for one pair) | ~10 | modeled (`DeterministicWithoutPluginSort` over the whole bounded space) |
| Init pipeline | `init.boot.test.ts` (7-gate lane), `init.matrix.test.ts` | 2 CI jobs, 40+45 min budgets | spec pending (#1383) |
| Upgrade lineage/pins | `platform-upgrade-e2e.test.ts` (1257 lines, incident replays) | ~25 | uncovered |
| Proposal lifecycle | `plugins/proposals/src/__tests__/proposals.test.ts` | ~9 | uncovered |

The artifact-reality (b)-bucket that must survive shrinking: init boot lanes, the Go
process-death plane (`tests/regression/framework/`), the two-process lock repro
(`db-lockfile.test.ts:148`), real-child dev-session tests, browser journey specs —
per #1383 these become conformed smokes on the decision lanes.

Load-sensitivity is documented in-file: `ci.yml:550-554` (three concurrent full stacks
exhausted runner RAM), `docs/agents/testing.md:110-118` (browser plane serial because
"specs share ports"), the Nov-08..12 backcompat nightly boot failures. The 40/45-minute
init budgets exist *because* artifact reality is sampled per-PR — exactly #1383's target.

## C. Own-code mocks (#1375 / #1369 class)

201 mock sites / 76 files: **153 own-module vs 47 external**. Per-tree: everything-dev
tests/unit 63, host 46, everything-dev ui 8, plugins/auth/ui 10, ui/src 6, better-near-auth 4,
everything-dev integration 16. `tests/regression/**` has **zero** mocks. The issue's
"86 of ~135" reconciles with a narrower methodology (CLI/host/auth/UI only).

Most-mocked own modules: `fastkv` ×14, `everything-dev/config` ×8, `near-signer` ×7,
`resolution/session` ×7, `codegen/*` ×12, `everything-dev/ui/auth` ×6,
`federation/loader|containers` ×10, `build-train` ×5, `version-manifest` ×5.

### Tautology flags (assertions conditioned on our own mock's verdict)

1. **`packages/everything-dev/tests/ui/hydrate.test.tsx:53-63 + :227`** — mocks the
   framework's own `ComposePayloadSchema.safeParse` with a hand-rolled check, then asserts
   "malformed payload → core-only fallback" against the mock's own definition of malformed.
   A real-schema regression stays green. No browser spec covers this path. **Fix: use the
   real schema with a genuinely malformed fixture.**
2. `ui/src/components/version-refresh-banner.test.tsx:18 + :42-49` — "a new version lands"
   is defined by the test's own captured callback; wiring-only.
3. `host/tests/integration/federation-cache.test.ts:21` — SRI verdict mocked; test name
   ("integrity") overstates what it verifies. Mitigated by the verification-spine suites.

### Delete-list candidates (#1369 bucket a — real-stack coverage already exists)

- `ui/src/components/version-refresh-banner.test.tsx` — fully duplicated by
  `tests/regression/browser/specs/update-banner.spec.ts` (incl. the anonymous/no-poll case).
- `host/tests/unit/snapshot-coordinator.test.ts`, `-hold.test.ts`, `snapshot-watch-extends-verify.test.ts`
  — overlap heavily with `host/tests/integration/snapshot-reconciler.test.ts` (real pipeline,
  fewer mocks). Keep `serving-swap-under-traffic` + `runtime-snapshot` (no real equivalent).
- `plugins/auth/ui/src/routes/**` happy-path facade tests — duplicated by
  `logout.spec.ts`, `device-link.spec.ts`, `auth-redirect.spec.ts`, `settings-api-keys.spec.ts`;
  keep the branch-level tests (passkey-unavailable, banned-hash).
- `packages/everything-dev/tests/ui/hydrate.test.tsx:183,176` (CSR-without-payload,
  concurrent bootstrap) — covered by `ssr-compose.spec.ts` + `dev-ssr-hydration.spec.ts`;
  the degraded-remote/digest-mismatch tests have **no** equivalent — keep until a spec exists.
- `host/tests/integration/federation-cache.test.ts` SRI-success leg — keep only the
  failure-injection leg.

The everything-dev/tests/unit 63 own-mocks are overwhelmingly legitimate seam isolation
for train orchestration (bucket b — keep); the real bucket-a clusters live **outside** that
tree. Legitimate-mock patterns worth codifying as the keep-rule: network/process boundaries,
real-browser-only boundaries (IndexedDB), fault injection into live Effect layers via
partial `importOriginal`, re-binding to real implementations (`facade-remote-setup.ts`).

## D. Doctrine conformance

- **Guarantee naming** (#1375's "every test names the guarantee"): not in
  `docs/agents/testing.md`, not enforced — but strong folk practice already
  (`train_swap_test.go:12` "the #940 arbiter", `swap_test.go:11` "the money test",
  `process-registry.test.ts:420` "issue #1198", incident-replay describes). Codifying it
  is low-friction; a `property-seed-pin`-style guard could enforce it.
- **Seed pinning**: guard (`property-seed-pin.test.ts:53-64`) scans only
  `packages/**/tests` + `plugins/**/__tests__`. host/tests, ui/src colocated, and
  tests/regression are unscanned — latent only (zero `fc.assert` there today), but the
  guard's claim is narrower than CI's test surface.
- **Suite-tier asymmetry**: everything-dev runs unit+integration in one parallel process
  locally but split jobs in CI — local invocations have strictly more concurrency than CI,
  so class-A races reproduce locally first.

## Prioritized actions

1. **P0 — fix the probe-then-close class once** (extends #1384's own remedy): bind-and-hold
   helper (`bindEphemeralPort(): {port, close}`); better, make `fake-service.mjs` /
   `fake-plugin-service.mjs` accept `--port 0` and report the OS-assigned port, eliminating
   the handoff; add error listeners to the five never-settling listens; replace the two
   random-pick harnesses with the `api/tests/setup.ts` pattern (or the shared
   `every-plugin/testing` export 016 already prescribes).
2. **P0 — name failures instead of timing out**: every fixture/listen gets an error path
   (converts the #1384 symptom into a 1s named assertion); propagate
   `child.exitCode` checks from `child-fixture.ts:467` into the dev-session harnesses.
3. **P1 — gate the five specs in CI** (#1368): the audit's bucket-a map above is the
   evidence base for #1369's delete list and #1383's shrink plan; three pending specs
   (#1370/#1371/#1383) cover the three largest uncovered protocol families.
4. **P1 — fix the tautologies** (hydrate schema real-parse; banner test delete).
5. **P2 — #1369 bucket-a deletions** per the list above (each cites its real-stack
   counterpart), plus signal-ize the T2 `waitForTimeout` negative windows (`expect.poll`).
6. **P2 — doctrine**: codify guarantee-naming; extend the seed-pin guard's scan roots to
   host/tests + ui/src + tests/regression; document the every-plugin fixed-port ranges and
   give them a disjointness test like the Go suite's.
7. **P3 — port hygiene**: replace `killStaleBootPorts`/`kill-stale-ports` SIGKILL-anything
   with allocation via `PortAllocator.acquireBlock` against a temp registry; stamp
   `reuseExistingServer` per regression variant; own the `.bos/test-sandboxes/` path in
   `bos clean`.
