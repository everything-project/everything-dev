# Plan 071: Abuse-control rate limits ship conservative defaults instead of failing open

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 6525639b..HEAD -- plugins/auth/src/services/rate-limit.ts plugins/auth/src/config-schemas.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW (defaults are the safe direction; only behavior change is for runtimes relying on "unset = unlimited")
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `6525639b`, 2026-11-27

## Why this matters

The abuse-control primitives shipped in #889 ("abuse-control primitives for
app-owned org admission policy") do nothing unless a runtime author knows to
configure them: `enforce` returns immediately when no rule is configured for an
operation, `abuseControl.rateLimits` is fully optional, and the root runtime
(the canonical posture per ADR 0028) sets no `abuseControl` block. Net effect:
`createOrganization`, `createOnboardingCode`, and `redeemOnboardingCode` are
unbounded in the root deployment, within only better-auth's default limiter.
Silent fail-open on a brand-new control.

Also note the storage reality: buckets are an in-process `Map` — reset on every
deploy/boot and per-replica. This plan ships defaults + surfacing; making the
store durable is a documented follow-up, not this plan.

## Current state

- `plugins/auth/src/services/rate-limit.ts:28-54` (verified — window is in **seconds**, `:48` `resetAt: now + rule.window * 1000`; the check-and-increment runs synchronously within one Effect gen, so it is atomic per event-loop turn):
  ```ts
  export const createRateLimiter = (rules: RateRules = {}): RateLimiterService => {
    const buckets = new Map<string, { count: number; resetAt: number }>();
    return {
      enforce: (operation, subject) =>
        Effect.gen(function* () {
          const rule = rules[operation];
          if (!rule) return;
          ...
          if (!bucket || bucket.resetAt <= now) {
            buckets.set(key, { count: 1, resetAt: now + rule.window * 1000 });
            return;
          }
          if (bucket.count < rule.max) { bucket.count += 1; return; }
          return yield* new RateLimitExceeded({ ... });
        }),
    };
  };
  ```
- `plugins/auth/src/config-schemas.ts:101-117` (verified): `abuseControl.rateLimits`
  with three optional `{ window, max }` operations: `createOrganization`,
  `createOnboardingCode`, `redeemOnboardingCode`.
- Where the limiter is consumed: find with
  `grep -rn "createRateLimiter\|RateLimiterService" plugins/auth/src --include='*.ts'`
  and read each `enforce(` call site before editing — the defaults must not
  change the ERROR shape (`RateLimitExceeded` with `retryAfterSeconds`).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Auth plugin tests | `pnpm --filter auth-plugin test` (workspace name per `plugins/auth/package.json`) | all pass |

## Scope

**In scope**:
- `plugins/auth/src/services/rate-limit.ts`
- `plugins/auth/src/config-schemas.ts` (comment on the optional block only, if wording needs it)
- a unit test file for the limiter (co-locate per the plugin's existing test layout: `plugins/auth/tests/unit/`)

**Out of scope**:
- Durable/atomic cross-replica storage (follow-up; note below).
- Any consumer's error handling.
- The relayer/gas-key paths (plan 070).

## Git workflow

- Branch: `advisor/071-abuse-control-defaults`
- Conventional commits, e.g. `fix(auth-plugin): abuse-control limits default to conservative caps with a boot notice`
- Do NOT push or open a PR.

## Steps

### Step 1: Conservative defaults

In `rate-limit.ts`, add:

```ts
const DEFAULT_RATE_RULES: RateRules = {
  createOrganization: { window: 3600, max: 5 },
  createOnboardingCode: { window: 86_400, max: 20 },
  redeemOnboardingCode: { window: 3600, max: 10 },
};
```

and change the lookup to `const rule = rules[operation] ?? DEFAULT_RATE_RULES[operation];`.
These numbers are a starting posture — mark them with a `KEEP`-style comment
noting the maintainer tunes them per deployment (the repo's comment convention:
plain comment, no `TODO` unless tracked).

### Step 2: Surface the default at boot

Where the limiter is constructed (the consumer of `createRateLimiter` — find it
first), log once at startup when **no explicit rules** were configured:
`logger.info("[abuse-control] no abuseControl.rateLimits configured — applying conservative defaults")`.
If the plugin has no logger in that scope, use the pattern its neighboring
services use (`grep -rn "logger" plugins/auth/src/services | head`).

### Step 3: Tests

Create `plugins/auth/tests/unit/rate-limit.test.ts`:

1. Default rules apply when constructed with no rules: 6th `createOrganization` enforce for the same subject within the window → `RateLimitExceeded` (assert the failure, e.g. via `Effect.runPromise` + `Exit`/`Either`, matching how the plugin's existing tests assert Effect failures).
2. Different subjects are independent buckets.
3. Explicit rules override defaults (configure a tiny window/max, advance time via the bucket reset logic — if the module cannot fake time, test with a `window: 0`-equivalent tiny rule or inject `now`; keep it simple, do not add a clock dependency).
4. `resetAt` expiry lets the count restart (only if a time seam exists without new deps; otherwise skip and note).

**Verify**: plugin unit tests → all pass.

### Step 4: Full gates

- Plugin full suite → all pass (an integration test that creates many orgs in one test run could now hit the default cap — if one does, raise that operation's default OR have the test configure explicit high limits; report which you did).
- `pnpm run typecheck` && `pnpm run lint` → exit 0.

## Test plan

- New unit file, four cases (Step 3).
- Pattern: nearest existing `plugins/auth/tests/unit/*.test.ts`.

## Done criteria

- [ ] `grep -n "DEFAULT_RATE_RULES" plugins/auth/src/services/rate-limit.ts` matches.
- [ ] New unit tests pass; plugin suite passes.
- [ ] `pnpm run typecheck` and `pnpm run lint` exit 0.
- [ ] `git status` shows only in-scope files modified.
- [ ] `docs/plans/README.md` status row updated.

## STOP conditions

Stop and report if:

- The excerpts do not match (especially if `window` units changed from seconds).
- A consumer relies on "unset = unlimited" in a way the defaults break beyond tests (report the call site).
- The existing org/onboarding integration suites trip the new caps in a way you cannot resolve by test-scoped explicit limits.

## Maintenance notes

- Follow-up (deliberately deferred): durable, atomic rate-limit storage. Better Auth's docs (concepts/rate-limit → Storage) define the right shape — `customStorage.consume` must check-and-increment in ONE operation because separate get/set lets concurrent requests pass a stale counter; a database-backed store also survives deploys (the in-process Map resets every publish). Adopt better-auth's `rateLimit.storage: "database"` for these operations or implement an atomic `consume`-shaped store.
- Reviewer: confirm the defaults' ERROR path is the existing `RateLimitExceeded` (same shape consumers already handle), not a new error class.
