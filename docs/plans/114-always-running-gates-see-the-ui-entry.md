# Plan 114: The always-running gates see the ui entry and the version wire

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md` — unless a reviewer dispatched you and told you
> they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat d3932d21..HEAD -- packages/everything-dev/src/services/deploy/smoke.ts packages/everything-dev/src/services/deploy/smoke-hydration.ts packages/everything-dev/tests/unit/deploy-smoke-hydration.test.ts tests/regression/browser/specs/ssr-compose.spec.ts tests/regression/browser/specs/csr-compose.spec.ts host/tests/integration/version-build-info.test.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: none
- **Category**: tests
- **Planned at**: commit `d3932d21`, 2026-12-15
- **Origin**: the 2026-12-15 journey audit (findings T1/T2/T3). In November
  2026 production served mixed generations for ~11 days while every gate was
  green: the compose payload's `remotes` map lacked the `ui` entry, so the
  client broke at hydrate while SSR HTML kept rendering. Evidence appendix:
  `docs/plans/108-byo-agent.md`.

## Why this matters

The incident's blind spot is still open at the tiers that run *always*:

- The deploy-train smoke never reads `compose.remotes` — its own unit-test
  fixture bakes the incident shape in as a **passing** input.
- The per-PR browser specs (the tier that gates every merge) assert only
  "*some* plugin remote keyed by any manifest name" — dropping just the `ui`
  entry passes. The one spec that asserts `remote.key === "ui"` runs only in
  release/nightly tiers.
- `/.well-known/version`'s observability fields (`watch.lastOutcome`,
  `restartRequired`, `verdict`) have zero test coverage — a regression that
  mislabels exactly the fields the incident class depends on would fail no
  test.

After this plan: a ui-entry drop fails the deploy smoke, fails the per-PR
browser tier, and the version wire's fields are pinned by tests.

## Current state

- `packages/everything-dev/src/services/deploy/smoke.ts` — the boot gate. The
  surface phase already holds the served document:

  ```ts
  // smoke.ts:313
  const document = await fetchStatusOk(`${baseUrl}/`).then((r) => r.text());
  ```

  Nothing after this reads the compose payload's `remotes` map.
- `packages/everything-dev/src/services/deploy/smoke-hydration.ts` — plugin
  route discovery inspects **only** `manifests`, never `remotes`:

  ```ts
  // smoke-hydration.ts:133-148 (excerpt)
  export function discoverPluginRoute(compose: unknown): RouteDiscovery {
    if (!isRecord(compose) || !Array.isArray(compose.manifests)) { /* skip */ }
    const pluginManifests = compose.manifests.filter(isPluginManifestRecord);
    if (pluginManifests.length === 0) { /* skip — core-only composition */ }
  ```

  It already imports the core key: `import { CORE_UI_PLUGIN_KEY } from
  "every-plugin/ui/manifest";` (line 1).
- `packages/everything-dev/tests/unit/deploy-smoke-hydration.test.ts:38-40` —
  the fixture carries the incident shape and the test passes:

  ```ts
  const composePayload = {
    digest: "abc123",
    remotes: [{ key: "votes", name: "votesRemote", entry: "https://cdn.test/votes/remoteEntry.js" }],
    manifests: [
      { name: "ui", manifestVersion: 2, routes: [{ id: "__root", type: "route", path: "/" }] },
      ...
  ```

  (`remotes` has no `ui` entry; `manifests` includes `ui`.)
- `tests/regression/browser/specs/ssr-compose.spec.ts:37-46` — asserts *any*
  plugin remote plus manifest presence:

  ```ts
  const authRemote = config.ui?.compose?.remotes?.find((remote) => manifestNames.has(remote.key));
  expect(authRemote, "compose payload must include a remote keyed by a manifest name").toBeTruthy();
  ...
  expect(manifestNames.has("ui"), "payload must embed the core ui manifest").toBe(true);
  ```

  Note: `manifestNames.has("ui")` asserts the **manifest list**, not the
  **remotes map**. `csr-compose.spec.ts:48-51` has the same shape.
- `tests/regression/browser/playwright.config.mjs:88-95` — the per-PR
  `dev:ssr` project runs only `dev-ssr-hydration`, `csr-compose`,
  `auth-redirect`, `app-load`. `ui-facade.spec.ts` (which does assert
  `remote.key === "ui"`, line 27-28) runs only in `start:ssr`/`backcompat`
  (release gate/nightly).
- `host/tests/integration/version-build-info.test.ts` — boots a real server
  (`runServer({ config })`, fetches `${origin}/.well-known/version`) and
  asserts only `build` presence/absence, `bootId`/`startedAt`,
  `deploymentDigest`, cache-control. Zero assertions on `watch`, `verdict`,
  `clientEvents`, `restartRequired`, `pendingRestart` (grep confirms).
- The endpoint wiring (`host/src/program.ts:292-329`) returns `verdict`,
  `clientEvents`, `restartRequired`, `pendingRestart`, `pointerDigest`,
  `deploymentDigest`, `bootId`, `startedAt`. `convergenceVerdict` is
  unit-tested (`packages/everything-dev/tests/unit/convergence-verdict.test.ts`)
  but the endpoint wiring is not.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Framework unit tests | `pnpm --filter everything-dev test:unit` | all pass |
| Host integration tests | `pnpm --filter host test` | all pass |
| Per-PR browser tier (SSR) | `pnpm run test:regression:browser:dev:ssr` | all pass |
| Per-PR browser tier (CSR) | `pnpm run test:regression:browser:dev:csr` | all pass |
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `packages/everything-dev/src/services/deploy/smoke-hydration.ts`
- `packages/everything-dev/src/services/deploy/smoke.ts`
- `packages/everything-dev/tests/unit/deploy-smoke-hydration.test.ts`
- `tests/regression/browser/specs/ssr-compose.spec.ts`
- `tests/regression/browser/specs/csr-compose.spec.ts`
- `host/tests/integration/version-build-info.test.ts`

**Out of scope** (do NOT touch, even though they look related):
- `packages/everything-dev/src/services/deploy/promote-probe.ts` — its
  `UNHEALTHY_WATCH_OUTCOMES` set has a separate known bug (`"held"` listed as
  unhealthy); planned separately (plan 125 / deferred findings).
- `packages/everything-dev/src/ui/inspect.tsx` — console-side predicate drift
  is a separate finding (DX-03), not this plan.
- Any change to the version endpoint's served fields — this plan only pins
  what exists; additive fields are plan 117.

## Git workflow

- Branch: `plan/114-compose-remotes-gates`
- Commit per step; message style: conventional commits, e.g.
  `test(everything-dev): smoke asserts the compose payload carries the core ui remote`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Add a pure remotes-evaluation helper to smoke-hydration.ts

Add an exported pure function beside `discoverPluginRoute`:

```ts
export interface RemotesVerdict {
  status: "ok" | "failed";
  detail: string;
}
export function evaluateComposePayloadRemotes(compose: unknown): RemotesVerdict
```

Behavior: if `compose` is not a record with a `remotes` array →
`{ status: "failed", detail: "the compose payload carries no remotes map" }`.
If no entry has `key === CORE_UI_PLUGIN_KEY` → failed, naming the incident
("the compose payload's remotes map is missing the core ui entry — the
mixed-generation incident shape; see docs/plans/108-byo-agent.md"). If every
manifest name that has a served ui source is absent from `remotes`, also
failed (manifest names are available on the same compose record). Otherwise
ok, listing the remote keys. Keep it pure — no fetch, no logging.

**Verify**: `pnpm --filter everything-dev test:unit -- deploy-smoke-hydration` →
existing tests still pass (no behavior change yet).

### Step 2: Unit-test the helper with the incident fixture

In `deploy-smoke-hydration.test.ts`, add cases modeled on the existing file's
structure: (a) the exact incident shape — `remotes: [{ key: "votes", … }]`
with `manifests` including `ui` — must return `status: "failed"`; (b) the
same payload with a `{ key: "ui", … }` remote added must return
`"ok"`; (c) a payload with no `remotes` array fails.

**Verify**: `pnpm --filter everything-dev test:unit -- deploy-smoke-hydration` →
new tests pass, including the negative case.

### Step 3: Wire the helper into the smoke's surface phase

In `smoke.ts`, after the surface-marker checks (the block at lines 315-330)
and before the hydration leg, extract the compose payload from the served
document the same way the hydration check does (`runHydrationCheck` receives
`document`; reuse its extraction path or the runtime-config extraction it
uses — read `runHydrationCheck`'s document handling first). Call
`evaluateComposePayloadRemotes`; on `status === "failed"` throw with the
detail. Log the ok case as an `ℹ` line like the neighboring checks.

**Verify**: `pnpm --filter everything-dev test:unit` → all pass (smoke.ts has
no direct unit test; the helper is tested in step 2 — this step is wiring).
`pnpm run typecheck` → exit 0.

### Step 4: The per-PR browser specs assert the core ui remote

In `ssr-compose.spec.ts`, inside the existing evaluate block, add:

```ts
const coreRemote = config.ui?.compose?.remotes?.find((remote) => remote.key === "ui");
expect(coreRemote, "compose payload must include the core ui remote — its absence is the 2026-11 mixed-generation incident shape").toBeTruthy();
```

Same addition in `csr-compose.spec.ts` (its evaluate block reads
`window.__RUNTIME_CONFIG__` — add the equivalent check on `compose!.remotes`).
Match the existing comment style; the comment should note this pins
#1460's incident shape.

**Verify**: `pnpm run test:regression:browser:dev:ssr` and
`pnpm run test:regression:browser:dev:csr` → all pass (on a healthy stack the
ui remote is present, so the new assertions hold).

### Step 5: Pin the version wire's quiet-path shape

In `host/tests/integration/version-build-info.test.ts`, extend the existing
"omits the build object" test (or add a sibling test following its
structure): assert on a fresh boot that the body carries `clientEvents` with
the four counter fields (`total`, `overflow`, `hydrateErrors`,
`composePayloadMalformed`, `facadeFailures` as numbers), that
`verdict.status` is `"healthy"` on a quiet boot, and that
`restartRequired`/`pendingRestart` are absent or empty. Read
`host/src/program.ts:292-329` first for the exact served shape.

**Verify**: `pnpm --filter host test` → all pass.

### Step 6: Pin the wire→status mapping for a failed watch

`packages/everything-dev/src/handlers/info.ts` maps a version payload to an
exit-code status (`watchWireOf`, `clientEventsOf`, `infoStatusOf`,
`infoExitsNonzero` — lines ~100-240). If these are not exported, export them.
Add a unit test (new file
`packages/everything-dev/tests/unit/info-wire.test.ts`, pattern:
`tests/unit/convergence-verdict.test.ts`) feeding a synthesized version
payload with `watch.lastOutcome: "swap-failed"` and
`watch.adopt.failureStreak: 3`, asserting `infoStatusOf` returns
`"adopt-failing"` and `infoExitsNonzero` is true; and a quiet payload mapping
to `"lockstep"`/false.

**Verify**: `pnpm --filter everything-dev test:unit -- info-wire` → passes.

## Test plan

- New: `evaluateComposePayloadRemotes` cases (incident shape, healthy, no
  remotes) in `deploy-smoke-hydration.test.ts`.
- New: core-remote assertions in `ssr-compose.spec.ts` + `csr-compose.spec.ts`.
- New: version-wire quiet-path assertions in `version-build-info.test.ts`.
- New: `info-wire.test.ts` for the payload→exit-code mapping.
- Verification: the Commands table, all green.

## Done criteria

- [ ] `pnpm --filter everything-dev test:unit` exits 0, including the new
      incident-fixture negative case
- [ ] `pnpm --filter host test` exits 0, including the new wire assertions
- [ ] `pnpm run test:regression:browser:dev:ssr` and `:dev:csr` exit 0 with
      the core-remote assertions in place
- [ ] `pnpm run typecheck && pnpm run lint` exit 0
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- The compose-payload extraction inside the smoke differs structurally from
  the runtime-config shape shown above (step 3 cannot reuse it cleanly) —
  stop and report what the document actually carries.
- The per-PR dev stacks serve compositions where the ui remote is legitimately
  absent (step 4's assertion fails on a healthy stack) — stop; that would
  mean the assertion's premise is wrong for that tier and needs a
  maintainer decision, not a test skip.
- The version endpoint's quiet boot legitimately returns a non-healthy
  verdict (step 5 fails) — stop and report the payload.

## Maintenance notes

- The armed-watch full-loop E2E (drive a failing tick through a real server
  and assert `watch.lastOutcome` semantics end to end) is deliberately not
  here — the unit tier now pins the mapping (step 6) and
  `host/tests/unit/snapshot-watch.test.ts` pins tick outcomes. If #1480's
  instance-replacement work touches the watch, extend step 5 to arm a test
  watch layer.
- `evaluateComposePayloadRemotes` is the seam #1460's guard
  (`coreFacadeRemoteMissing`) should converge with — keep the message wording
  aligned with that guard's.
