# Plan 073: The bootstrap-admin seam refuses production unless explicitly escaped

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 6525639b..HEAD -- plugins/auth/src/bootstrap-admin.ts plugins/auth/src/index.ts tests/regression/lib/regression-env.mjs tests/regression/lib/http-seed.mjs tests/regression/lib/start-container.mjs`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW-MED (the regression harnesses legitimately run this seam in production-mode processes — the escape hatch must be wired into them or the regression suites break; that wiring is in scope)
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `6525639b`, 2026-11-27

## Why this matters

`plugins/auth/src/bootstrap-admin.ts` activates when
`AUTH_BOOTSTRAP_ADMIN_API_KEY` is set and inserts an admin-role user plus an
enabled, non-rate-limited `user-keys` API key that verifies through the normal
`x-api-key` path. The only production protection today is a **comment**
claiming "the boot log says so" — but no such log exists in the file, and
nothing refuses the seam in production. A leaked or injected env var silently
mints a durable platform-admin credential at boot.

Dev/test-only seams should fail loud where they are not wanted. This plan adds
the refusal (with an explicit escape hatch for harnesses that legitimately need
it) plus the boot log the comment already claims exists.

## Current state

- `plugins/auth/src/bootstrap-admin.ts:34-50` (verified):
  ```ts
  /**
   * Dev/test-only seam (ADR 0038 addendum): when `AUTH_BOOTSTRAP_ADMIN_API_KEY`
   * is set, boot-time seeding via the API needs a platform admin + real API key
   * row before any HTTP helper can run. ...
   * The environment's presence of the secret is the explicit opt-in — no
   * production deployment should ever set this variable (the boot log says so).
   */
  export function ensureBootstrapAdmin({ db, secret }: { db: Database; secret: string }) {
    return Effect.gen(function* () {
      const now = new Date();
      let user = yield* dbQuery(() =>
        db.query.user.findFirst({ where: eq(schema.user.email, BOOTSTRAP_ADMIN_EMAIL) }),
      );
  ```
  The seam continues to upsert the admin user and insert the API key
  (`:45-115` per audit; read the whole file before editing).
- Call site: `plugins/auth/src/index.ts:75` — `yield* ensureBootstrapAdmin({...})` inside plugin initialize (read `index.ts:60-90` for surrounding context).
- Regression harnesses that set the variable (verified by grep): `tests/regression/lib/regression-env.mjs`, `tests/regression/lib/http-seed.mjs`, `tests/regression/lib/start-container.mjs`. Regression stacks run production-shaped processes (the host test script pins `NODE_ENV=production`), so a hard NODE_ENV refusal would break them unless they set the escape hatch.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Auth plugin tests | `pnpm --filter auth-plugin test` (workspace name per `plugins/auth/package.json`) | all pass |
| Regression lib unit tests | `pnpm run test:regression:unit` | all pass |

## Scope

**In scope**:
- `plugins/auth/src/bootstrap-admin.ts`
- `plugins/auth/src/index.ts` (only if the guard needs the env read at the call site — prefer keeping it inside `ensureBootstrapAdmin`)
- `tests/regression/lib/regression-env.mjs`, `tests/regression/lib/http-seed.mjs`, `tests/regression/lib/start-container.mjs` (set the escape hatch alongside the existing variable)
- a unit test for the guard (co-locate per the plugin's test layout)

**Out of scope**:
- The admin user/key insertion logic itself (only the guard around it).
- The auth plugin's other dev/test seams.
- CI workflow files.

## Git workflow

- Branch: `advisor/073-bootstrap-admin-guard`
- Conventional commits, e.g. `fix(auth-plugin): bootstrap-admin refuses production without an explicit escape hatch`
- Do NOT push or open a PR.

## Steps

### Step 1: Add the guard + the promised log

At the top of `ensureBootstrapAdmin`'s Effect.gen (before any DB access):

```ts
const isProduction = process.env.NODE_ENV === "production";
const allowInProduction = process.env.AUTH_BOOTSTRAP_ADMIN_ALLOW_PROD === "1";
if (isProduction && !allowInProduction) {
  return yield* new BootstrapAdminRefused({
    message:
      "AUTH_BOOTSTRAP_ADMIN_API_KEY is set but this is a production process. " +
      "Set AUTH_BOOTSTRAP_ADMIN_ALLOW_PROD=1 to deliberately enable the seam.",
  });
}
```

Define `BootstrapAdminRefused` as a `Data.TaggedError` following the file's /
plugin's existing tagged-error pattern (grep `Data.TaggedError` in
`plugins/auth/src` for the house style; the error must surface as a loud
plugin-init failure — the file header already promises "Any failure here fails
plugin init loudly").

Then add the WARN log the comment claims exists, at every activation (dev,
test, and escaped production):

```ts
yield* Effect.logWarning(
  `[bootstrap-admin] seam active — minting admin user ${BOOTSTRAP_ADMIN_EMAIL} + platform API key ` +
  (isProduction ? "(PRODUCTION escape hatch engaged)" : "(dev/test)"),
);
```

(Use the plugin's logging convention — grep `Effect.log` / `logger` in
`plugins/auth/src` and match; `BOOTSTRAP_ADMIN_EMAIL` is a static constant, safe
to log.) Update the file header comment to describe the guard and the escape
hatch instead of the false "the boot log says so" sentence.

### Step 2: Wire the escape hatch into the regression harnesses

In each of the three files, wherever `AUTH_BOOTSTRAP_ADMIN_API_KEY` is set
(grep each file), add the adjacent line setting
`AUTH_BOOTSTRAP_ADMIN_ALLOW_PROD: "1"` in the same env object/record. These
stacks are deliberate, operator-controlled test environments — the hatch is
exactly for them.

**Verify**: `pnpm run test:regression:unit` → all pass (these are the lib unit
tests; the full browser/http regression suites are NOT required for this plan —
they need databases per AGENTS.md and are CI-gated).

### Step 3: Unit tests

Create the guard test (co-locate per the plugin's layout; model after an
existing unit test's harness — if building the plugin is too heavy, test the
guard as an extracted pure function `bootstrapAdminGuard(nodeEnv: string | undefined, allowFlag: string | undefined): Effect<..., BootstrapAdminRefused, never>`):

1. NODE_ENV=production, no hatch → refuses with the named error.
2. NODE_ENV=production + `AUTH_BOOTSTRAP_ADMIN_ALLOW_PROD=1` → proceeds.
3. NODE_ENV unset/development → proceeds.

**Verify**: plugin unit tests → all pass.

### Step 4: Full gates

- Auth plugin full suite → all pass (an integration test may exercise the seam in a production-NODE_ENV process — if one breaks, have that test set the hatch in its env and name it in NOTES).
- `pnpm run typecheck` && `pnpm run lint` → exit 0.

## Test plan

- Guard unit test, three cases (Step 3).
- Existing suites stay green with the harness env additions (Step 2).

## Done criteria

- [ ] `grep -n "AUTH_BOOTSTRAP_ADMIN_ALLOW_PROD" plugins/auth/src/bootstrap-admin.ts tests/regression/lib/regression-env.mjs tests/regression/lib/http-seed.mjs tests/regression/lib/start-container.mjs` matches all four files.
- [ ] `grep -n "the boot log says so" plugins/auth/src/bootstrap-admin.ts` returns no matches.
- [ ] Guard unit tests pass; plugin suite and `pnpm run test:regression:unit` pass.
- [ ] `pnpm run typecheck` and `pnpm run lint` exit 0.
- [ ] `git status` shows only in-scope files modified.
- [ ] `docs/plans/README.md` status row updated.

## STOP conditions

Stop and report if:

- The excerpts do not match.
- A consumer of the seam runs with NODE_ENV=production that is NOT one of the three harness files (grep `AUTH_BOOTSTRAP_ADMIN_API_KEY` across the repo; report every setter you find and whether you covered it).
- The guard cannot fail loud at plugin init in the plugin's error idiom without a new error class the plugin's contract doesn't allow (report the constraint).

## Maintenance notes

- The escape hatch is deliberately a separate variable so a leaked key variable alone never re-enables the seam in production.
- If CI later wants to assert no production deployment sets the key, the guard error message is the anchor.
- Reviewer: confirm the three harness edits set the hatch in the SAME env objects that already set the key variable (not a parallel config path).
