# Plan 115: The stage tier is honest — gates read the body, failures name the cause and the fix, non-TTY destroys require consent

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md` — unless a reviewer dispatched you and told you
> they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat d3932d21..HEAD -- packages/everything-dev/src/handlers/stage.ts packages/everything-dev/src/cli/commands/stage.ts packages/everything-dev/src/contract.ts packages/everything-dev/src/services/hosting/fly.ts packages/everything-dev/src/services/hosting/docker.ts packages/everything-dev/src/services/hosting/adapter.ts packages/everything-dev/src/services/deploy/smoke.ts packages/everything-dev/tests/unit/hosting-adapter-docker.test.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (the non-TTY destroy flip changes destructive-command
  semantics; ship in the release notes)
- **Depends on**: none (parallel-safe with plan 114 except both touch
  `smoke.ts` — land 114 first or rebase)
- **Category**: bug
- **Planned at**: commit `d3932d21`, 2026-12-15
- **Origin**: the 2026-12-15 journey audit (findings S1/S3/T4). The stage
  plane is the tier agents ship through (`bos stage deploy` → Fly Machines →
  the shareable URL).

## Why this matters

Four failure-mode bugs stack on the default link tier:

1. **The health gate reads status codes only.** Both adapters count any 2xx as
   healthy, but the host deliberately returns **200 with
   `status: "degraded"`** unless composition fully failed (only
   `compositionHealth.status === "failed"` yields 503). A stage deploy — and
   the smoke's health leg — reports green on a host announcing "degraded".
2. **`HealthTimeout` discards why it timed out.** Every failed probe is
   swallowed (`Effect.orElseSucceed(() => false)`), so DNS failure vs pending
   TLS cert vs 502 crash-loop is unrecoverable by timeout time; the CLI
   stringifies the tagged error. Contrast: the Railway leg in the same repo
   names the exact next action.
3. **A failed deploy leaks billable resources silently.** On
   `DeployFailed`/`HealthTimeout` nothing tears down the Fly app + shared IPv4
   + cert the stack already created, and the failure render never suggests
   `bos stage destroy <stage>`.
4. **Non-TTY destroys proceed without consent.** The confirmation gate runs
   only when stdin **is** a TTY — agents and CI (the environment this platform
   explicitly targets) destroy machines + DNS with zero friction.

## Current state

- `packages/everything-dev/src/services/hosting/adapter.ts:42-46`:

  ```ts
  export class HealthTimeout extends Schema.TaggedError<HealthTimeout>()("HealthTimeout", {
    stage: Schema.String,
    url: Schema.String,
    attempts: Schema.Finite,
  }) {}
  ```

- `packages/everything-dev/src/services/hosting/fly.ts:259-277` (docker.ts:163-187
  is the identical shape):

  ```ts
  const healthy = yield* http.execute(HttpClientRequest.get(`${url}${healthPath}`)).pipe(
    Effect.map((response) => response.status >= 200 && response.status < 300),
    Effect.orElseSucceed(() => false),
  );
  if (healthy) return url;
  if ((yield* Clock.currentTimeMillis) >= deadline) {
    return yield* new HealthTimeout({ stage, url, attempts });
  }
  ```

- `host/src/program.ts:252-255,288` — `/health` computes
  `status: apiReady && composeOk && !probeFailed && compositionHealth.status !== "failed" ? "ready" : "degraded"`
  and serves it with HTTP 200 unless `compositionHealth.status === "failed"`
  (503).
- `packages/everything-dev/src/services/deploy/smoke.ts:266-275` — the smoke
  health leg uses `fetchStatusOk` (2xx) and asserts only
  `!health.snapshot?.booted`, never `status === "ready"`.
- `packages/everything-dev/src/handlers/stage.ts:14-19` — `describeError`
  flattens tagged errors to strings; `:99/:158/:176` apply it to deploy,
  status, stop. `:182-188` — the destroy gate:

  ```ts
  stageDestroy: builder.stageDestroy.effect(function* (_opts, input) {
    if (!input.yes && process.stdin.isTTY) {
      const confirmed = yield* confirmDestroy(input.stage);
      if (p.isCancel(confirmed) || !confirmed) {
        return { status: "error" as const, error: "Cancelled" };
      }
    }
  ```

  (`:195-196` — destroy *does* branch on `_tag === "InstanceNotFound"`, so
  typed branching is already the file's winner where it exists.)
- `packages/everything-dev/src/contract.ts:1940-1948`:

  ```ts
  export const StageDeployResultSchema = Schema.Struct({
    status: Schema.Literals(["deployed", "error"]),
    stage: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    app: Schema.optional(Schema.String),
    generatedSecret: Schema.optional(Schema.String),
    warning: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
  });
  ```

  The publish twin carries a typed `kind` discriminator
  (`handlers/deploy.ts:43-47,99` + `services/deploy/errors.ts:87-97`) — the
  convention to follow.
- `packages/everything-dev/src/cli/commands/stage.ts:14-17` — the deploy
  renderer prints only `Deploy failed: ${result.error}`.
- Test pattern to follow: `packages/everything-dev/tests/unit/hosting-adapter-docker.test.ts:120-140`
  builds the adapter against a fake health endpoint and asserts a typed
  `HealthTimeout`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Framework unit tests | `pnpm --filter everything-dev test:unit` | all pass |
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| CLI smoke | `node packages/everything-dev/dist/cli.mjs stage --help` | usage prints (build first: `pnpm run build everything-dev`) |

## Scope

**In scope** (the only files you should modify):
- `packages/everything-dev/src/services/hosting/adapter.ts`
- `packages/everything-dev/src/services/hosting/fly.ts`
- `packages/everything-dev/src/services/hosting/docker.ts`
- `packages/everything-dev/src/handlers/stage.ts`
- `packages/everything-dev/src/cli/commands/stage.ts`
- `packages/everything-dev/src/contract.ts` (stage result schemas only)
- `packages/everything-dev/src/services/deploy/smoke.ts` (health leg only)
- `packages/everything-dev/tests/unit/hosting-adapter-docker.test.ts`
- `packages/everything-dev/tests/unit/` (new stage-gate unit test file)

**Out of scope** (do NOT touch):
- `host/src/program.ts` — `/health`'s 200-on-degraded semantics are the
  serving plane's decided shape; the gate reads the body instead.
- Auto-teardown of resources on failure — this plan adds the hint, not the
  destroy (MED-risk design decision for a follow-up).
- `packages/everything-dev/src/services/deploy/smoke-hydration.ts` — plan
  114's surface.

## Git workflow

- Branch: `plan/115-stage-tier-honest`
- Commit per step; conventional commits, e.g.
  `fix(everything-dev): the stage health gate reads the /health body, not the status code`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: `HealthTimeout` carries the last probe failure

Extend the schema with an optional cause: `lastError: Schema.optional(Schema.String)`
and keep `attempts`. In both adapters' `waitForHealth`, capture the failure
instead of discarding it — replace `Effect.orElseSucceed(() => false)` with a
catch that records a short description (use the repo's `describeCauseChain`
pattern or the `describeFlyError` local in fly.ts) into a local
`lastProbeError`, then returns `false`. Include it on the `HealthTimeout`:
`new HealthTimeout({ stage, url, attempts, ...(lastProbeError ? { lastError: lastProbeError } : {}) })`.

**Verify**: `pnpm run typecheck` → exit 0.

### Step 2: The health gate reads the body

In both adapters, change the healthiness predicate: parse the response body
as JSON and require 2xx **and** `body.status === "ready"`. Read the body via
`response.text` (Effect 4 HttpClient — see `handlers/info.ts`'s
`fetchVersionPayload` for the served-shape pattern). A body that isn't JSON
or lacks `status` counts as not healthy (the poll loop retries until the
deadline either way, so transient boot states keep polling). In
`packages/everything-dev/src/services/deploy/smoke.ts`'s health leg, keep the
existing fetch but add: if the parsed body carries `status` and it isn't
`"ready"`, fail with the body's `error`/`failures`/`warning` fields inlined.

**Verify**: `pnpm --filter everything-dev test:unit -- hosting-adapter-docker`
→ existing tests pass (update the fake health endpoint in the test fixture to
serve `{ status: "ready" }` — a 200-only fixture now correctly times out).

### Step 3: Unit-test the stricter gate

Extend `hosting-adapter-docker.test.ts` (the fake-endpoint pattern): (a) a
health endpoint returning 200 + `{ status: "degraded" }` for the whole window
yields `HealthTimeout` (not success); (b) the same endpoint flipping to
`{ status: "ready" }` mid-window succeeds; (c) the `HealthTimeout` carries
`lastError` describing the last probe. Use a short injected health timeout —
follow how the existing deadline test builds the layer.

**Verify**: `pnpm --filter everything-dev test:unit -- hosting-adapter-docker` →
new tests pass.

### Step 4: Stage failures name their kind and the next action

In `contract.ts`, add to `StageDeployResultSchema` (and the status/stop
result schemas where an `error` field exists): `kind: Schema.optional(Schema.Literals(["deploy-failed", "health-timeout", "hosting-error", "instance-not-found"]))`
and `hint: Schema.optional(Schema.String)`. In `handlers/stage.ts`, before
`describeError` flattening, branch on `_tag` the way the destroy branch
already does: `HealthTimeout` → `kind: "health-timeout"` with a hint naming
`lastError`, `bos stage status <stage>` for a live look, and
`bos stage destroy <stage>` to reclaim resources; `DeployFailed` →
`kind: "deploy-failed"` with the reclaim hint ("the failed attempt may have
left the Fly app/IP/cert allocated — `bos stage destroy <stage>` frees them");
`HostingOperationFailed` → `"hosting-error"`; `InstanceNotFound` →
`"instance-not-found"` (the destroy path already maps this — reuse). In
`cli/commands/stage.ts`'s `stageDeploy` renderer, print `hint` under the
error line when present.

**Verify**: `pnpm run typecheck` → exit 0; `pnpm --filter everything-dev test:unit`
→ all pass.

### Step 5: Non-TTY destroy requires consent

Extract the gate decision into a tiny exported pure function in
`handlers/stage.ts`:

```ts
export const destroyConfirmationAction = (yes: boolean, isTTY: boolean): "confirm" | "refuse" | "proceed" =>
  yes ? "proceed" : isTTY ? "confirm" : "refuse";
```

`"refuse"` returns `{ status: "error", error: "bos stage destroy in non-interactive mode requires --yes — this destroys the stage's machines, app, and DNS/cert" }`. The handler switches on the action. This flips non-TTY behavior from
destroy-by-default to refuse-by-default; call that out in the commit message
for the release notes.

**Verify**: new unit test asserting the three-branch table; run it.

### Step 6: Renderer prints the refusal clearly

In `cli/commands/stage.ts`, the destroy result renderer already prints
`error` strings — confirm the refusal message renders (no code change
expected; adjust only if the renderer swallows non-`error` fields).

**Verify**: `pnpm run build everything-dev` then
`echo | node packages/everything-dev/dist/cli.mjs stage destroy definitely-not-a-real-stage --substrate docker 2>&1 | head -5`
→ refusal text (not a prompt hang, not a destroy attempt). If the command
needs a live session to reach the gate, verify via the unit test instead and
say so in NOTES.

## Test plan

- `hosting-adapter-docker.test.ts`: degraded-body timeout, ready-flip success,
  `lastError` presence (step 3).
- New `stage-gate.test.ts` (or beside existing stage tests): the
  `destroyConfirmationAction` table (step 5); the `_tag → kind` mapping as a
  pure-function test if extracted (step 4).
- Verification: `pnpm --filter everything-dev test:unit` all pass.

## Done criteria

- [ ] `waitForHealth` in both adapters requires 2xx + `status === "ready"`, and
      `HealthTimeout` carries `lastError`
- [ ] `StageDeployResultSchema` has `kind`/`hint`; the renderer prints hints
- [ ] Non-TTY `stage destroy` without `--yes` refuses with the naming message
- [ ] `pnpm --filter everything-dev test:unit`, `pnpm run typecheck`,
      `pnpm run lint` all exit 0
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- The docker substrate's health endpoint is not the host's `/health` (i.e.
  its `healthPath` default points somewhere without a `status` field) — stop
  and report the actual default; the body check may need a per-substrate
  shape.
- Existing tests pin 200-only health fixtures in more places than the docker
  adapter test (step 2 churns >5 test files) — stop and report the list.
- The `kind` Literals collide with names already used in
  `services/deploy/errors.ts` for different meanings — stop; pick distinct
  literals only with the maintainer's OK.

## Maintenance notes

- The non-TTY refusal is a behavior change any stage-tearing CI script feels
  immediately — it must be in the release notes (changeset, `fix` with a
  breaking-behavior note).
- Auto-teardown (`--on-failure=destroy`) and a supervisor-aware replacement
  actuator are the deliberate next steps; #1480 owns the replacement path —
  do not start either here.
- When plan 112's `TrainReason` error sum absorbs the hosting family, the
  `kind` literals should map onto it 1:1.
