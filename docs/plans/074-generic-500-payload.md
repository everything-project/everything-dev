# Plan 074: Unhandled 500s return a generic payload — internal messages and causes stay in logs

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 6525639b..HEAD -- host/src/program.ts host/src/utils/errors.ts host/src/services/errors.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW (clients already receive full details today; narrowing can only remove information — the risk is breaking a client that errors on the old shape, hence the APIError carve-out)
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `6525639b`, 2026-11-27

## Why this matters

`host/src/program.ts:112-123` — the Hono `onError` handler responds
`c.json({ error: details.message, cause: details.cause }, 500)` for ANY thrown
error, where `extractErrorDetails` (`host/src/utils/errors.ts`) pulls message,
cause (including squashed Effect causes), and stack. Stack goes to server logs
only, but **message + cause go to the client** — any runtime error reaching the
handler leaks internal detail (file paths, upstream service error text from
FastKV/RPC/OutLayer, query fragments) to any client that can trigger a failure.
That aids reconnaissance and produces confusing error surfaces.

The fix: reflect details only for error classes the repo controls or that are
designed as client-facing; everything else gets a generic payload. Full detail
already goes to server logs — that part stays.

## Current state

- `host/src/program.ts:108-123` (verified):
  ```ts
  app.onError((err: unknown, c: Context<HonoEnv>) => {
    const details = extractErrorDetails(err);
    logger.error(`[Hono Error] ${c.req.method} ${c.req.path}`);
    logger.error(`[Hono Error] Message: ${details.message}`);
    if (details.cause) { logger.error(`[Hono Error] Cause: ${details.cause}`); }
    if (details.stack) { logger.error(`[Hono Error] Stack:\n${details.stack}`); }
    return c.json({ error: details.message, cause: details.cause }, 500);
  });
  ```
- `host/src/utils/errors.ts:1-40` (verified) — `extractErrorDetails`: handles
  `Error`, Effect `Cause` (via `Cause.squash` for `_tag`-shaped causes), and
  falls back to stringification.
- `host/src/services/errors.ts` (verified) — the host's tagged error classes:
  `ExposeModuleMissing`, `FederationError`, `PluginError`,
  `HostServerError` (all `Data.TaggedError`, all with repo-controlled
  `.message` getters). Check for more classes in that file before finalizing
  the allow-list.
- Better Auth errors: the auth endpoints are mounted through better-auth's own
  handler — check how auth errors flow. `grep -rn "APIError" host/src --include='*.ts'`
  to see whether the host ever constructs/forwards `APIError`. If better-auth's
  handler returns its own JSON error responses directly (likely — it has its
  own error handling), the Hono onError case for auth routes may never fire;
  verify rather than assume, and only carve out `APIError` if instances of it
  actually reach `onError`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Host tests | `pnpm --filter host test` | all pass |

## Scope

**In scope**:
- `host/src/program.ts` (the onError handler)
- `host/src/utils/errors.ts` (may gain an exported `clientSafeErrorPayload(error, allowedClasses)` helper)
- a host test file for the handler behavior (create or extend — check `host/tests/unit/` and `host/tests/integration/` for an existing program/app test to extend)

**Out of scope**:
- The auth endpoints' own error responses (better-auth's handler).
- `extractErrorDetails` itself — logging keeps using it unchanged.
- Any non-500 error path.

## Git workflow

- Branch: `advisor/074-generic-500-payload`
- Conventional commits, e.g. `fix(host): generic 500 payload; internal detail stays in logs`
- Do NOT push or open a PR.

## Steps

### Step 1: Classify before serializing

In `program.ts`'s onError (or a helper in `utils/errors.ts`):

- Build the client payload from `details` ONLY when `err` is an instance of a
  repo-controlled class: the `Data.TaggedError` classes from
  `host/src/services/errors.ts` (check the full file for the complete list) or
  `APIError` from better-auth **if Step 0's verification showed APIError
  instances reach this handler**.
- Detection helper: tagged errors have `_tag` (Effect `Data.TaggedError`); use
  `err instanceof Error && "_tag" in err` plus membership in the known tag set,
  or direct `instanceof` against the imported classes (prefer `instanceof` —
  the classes are importable).
- Known-safe → `{ error: details.message }` with the error's own HTTP status
  when the class carries one (tagged classes here do not; use 500).
- Unknown → `{ error: "Internal server error" }`.
- **Drop `cause` from the response entirely** (all cases) — it remains in the
  server log lines, unchanged.
- Keep every existing `logger.error` line exactly as-is.

### Step 2: Test

Create/extend a host test that drives the handler without standing up the full
program if possible (export the payload-decision as a pure function —
`clientErrorPayload(err: unknown, logContext): { status: number; body: unknown }`
— and unit-test it), plus one integration-style test if the host test harness
already mounts the app cheaply:

1. Unknown `new Error("SECRET-INTERNAL-DETAIL")` → body is exactly `{ error: "Internal server error" }`; no internal string.
2. `new FederationError({ remoteName: "x", cause: new Error("inner") })` → body carries the FederationError message, no `cause` field, no "inner".
3. `APIError` case → only if instances reach onError (else mark skipped in NOTES with the evidence from Step 0's grep).
4. An error with an `Error.cause` chain → cause absent from body, present in what `extractErrorDetails` returns for logging.

**Verify**: `pnpm --filter host test -- <new-file-name>` → pass.

### Step 3: Full gates

- `pnpm --filter host test` → all pass. If an existing host test asserts the old body shape (`{ error: details.message, cause: ... }`), update its expectation to the new rule and name it in NOTES — check what it was actually guarding before changing it (a test pinning "auth errors surface their message" should keep passing via the APIError carve-out).
- `pnpm run typecheck` && `pnpm run lint` → exit 0.

## Test plan

- New unit tests (Step 2's four cases) + corrected existing expectations (Step 3).

## Done criteria

- [ ] `grep -n "cause: details.cause" host/src/program.ts` returns no matches.
- [ ] New tests pass; full host suite passes.
- [ ] `pnpm run typecheck` and `pnpm run lint` exit 0.
- [ ] `git status` shows only in-scope files modified.
- [ ] `docs/plans/README.md` status row updated.

## STOP conditions

Stop and report if:

- The excerpts do not match.
- Verification shows better-auth errors DO reach `onError` but are not `APIError` instances (report the actual error shape you observed in tests/code; do not invent a carve-out).
- An existing test's old-shape assertion is load-bearing for a different guarantee (report what it guards).

## Maintenance notes

- When plan 009 (error taxonomy unification, open in the plan queue) lands, revisit the allow-list — the safe-class set is the same inventory that consolidation will touch.
- A correlation id in the generic payload (`requestId`) is a natural follow-up if the host gains request-id middleware; not in this plan.
- Reviewer: confirm the log lines kept every detail (the debugging story must not regress — only the response narrows).
