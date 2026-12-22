# Plan 075: Pin the org API-key access contract with negative integration tests

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 6525639b..HEAD -- plugins/auth/tests/integration/api-keys.test.ts plugins/auth/src/services/api-keys.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: tests (security regression pin)
- **Planned at**: commit `6525639b`, 2026-11-27

## Why this matters

A 2026-11-27 audit flagged org API-key create/update/delete as a potential
cross-org IDOR: the service layer forwards a caller-supplied `organizationId`
with no membership probe of its own (`plugins/auth/src/services/api-keys.ts:120-135`,
contrast `createDeployKey:144-167` which does probe ownership). Verification
against the exact pinned upstream (`@better-auth/api-key@1.7.14`, read from the
npm tarball) **cleared the finding**: better-auth enforces membership + the
organization plugin's `apiKey` permissions on every org-key operation
(`checkOrgApiKeyPermission` throws `USER_NOT_MEMBER_OF_ORGANIZATION` /
`INSUFFICIENT_API_KEY_PERMISSIONS`), rejects client-supplied `userId`, and the
repo's oRPC layer passes the authenticated `context.userId`, never caller input.

The gap is now **test coverage, not code**: the existing suite only covers a
member-owner (`plugins/auth/tests/integration/api-keys.test.ts:471-485` creates
an org key from a user who owns the org). Nothing pins that a non-member is
refused. If a future better-auth bump or repo change silently dropped that
enforcement, nothing would fail. This plan adds the negative pins.

## Current state

- `plugins/auth/tests/integration/api-keys.test.ts:471-486` (verified) — the
  structural pattern to model after:
  ```ts
  it("creates an org-keys key from a bare create with organizationId", async () => {
    const user = await createTestUser(services.services);
    const org = await createTestOrg(services.services, user.userId);
    const res = await authRequest(user.cookie, "/api-key/create", {
      method: "POST",
      body: { name: "bare org key", organizationId: org.id },
    });
    expect(res.status).toBe(200);
    const created = (await res.json()) as { key: string; configId: string; referenceId: string };
    expect(created.key).toMatch(/^org_/);
    ...
  });
  ```
  Helpers available in this file: `createTestUser`, `createTestOrg`,
  `createTestApiKey`, `authRequest(cookie, path, init)`, `services.services`.
  Read the file's helper definitions before writing tests.
- The oRPC surface (for awareness, do not modify): contract input fields are
  `name/prefix/expiresIn/rateLimit/organizationId/configId`
  (`plugins/auth/src/contract/api-keys.contract.ts:23-36`); handlers pass
  `context.userId` from `requireAuth` (`plugins/auth/src/handlers/api-keys.ts:18-38`).
- Expected upstream refusals: FORBIDDEN (HTTP 403) with error codes
  `USER_NOT_MEMBER_OF_ORGANIZATION` / `INSUFFICIENT_API_KEY_PERMISSIONS`;
  update/delete of someone else's key may surface as NOT_FOUND depending on
  upstream's lookup — assert what you observe ONCE and pin that (the point is
  "not 200"), noting the exact code in a comment.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Auth plugin integration tests | `pnpm --filter auth-plugin test` (workspace name per `plugins/auth/package.json`; CI runs the integration suite via the plugin-tests job) | all pass |

## Scope

**In scope**:
- `plugins/auth/tests/integration/api-keys.test.ts` (extend only)

**Out of scope**:
- `plugins/auth/src/**` — no production changes; the audit cleared the code.
- Any other test file.

## Git workflow

- Branch: `advisor/075-org-key-negative-pins`
- Conventional commits, e.g. `test(auth-plugin): pin org api-key non-member refusals`
- Do NOT push or open a PR.

## Steps

### Step 1: Non-member create refusal

In the org-keys describe block, add:

```ts
it("refuses an org key create for an organization the caller does not belong to", async () => {
  const member = await createTestUser(services.services);
  const outsider = await createTestUser(services.services);
  const org = await createTestOrg(services.services, member.userId);

  const res = await authRequest(outsider.cookie, "/api-key/create", {
    method: "POST",
    body: { name: "intrusion", organizationId: org.id },
  });

  expect(res.status).toBe(403);
  // Upstream: USER_NOT_MEMBER_OF_ORGANIZATION (better-auth @better-auth/api-key org-key access control)
});
```

Run it. If the observed status/code differs from 403 (e.g. the test harness's
session plumbing differs), pin the OBSERVED refusal (any non-2xx that is not a
harness artifact) and record the actual status/code in the comment — the pin's
purpose is "a non-member cannot mint an org key", not a specific status code.

### Step 2: Non-member read/update/delete refusals

Three more tests, same helper pattern:

1. Create an org key as `member`; then `outsider` PATCHes
   `/api-key/{id}` (the contract route is
   `PATCH /v1/auth/api-keys/{id}` — check how existing tests address oRPC
   routes; some suites use `authRequest` against better-auth paths directly,
   others through the oRPC test handlers — match whichever the file's
   update/delete tests already use). Assert non-2xx refusal.
2. Same for DELETE.
3. Same for the org key LIST path with `organizationId` query
   (upstream checks `read` permission for org-scoped lists —
   `checkOrgApiKeyPermission(..., "read")`).

Note the exact refusal codes observed, in comments.

### Step 3: Member-variant sanity (keeps the pins from over-tightening)

One positive test: a second MEMBER of the org (add via the org plugin's
membership flow used elsewhere in this test file — if the file only has
owner-members, create membership with the same mechanism `createTestOrg`
or the org plugin's `addMember` harness exposes) can list org keys with
`read`-allowed role expectations of this repo's roles. If the repo's org roles
deny members `apiKey` permissions entirely, the OBSERVED behavior for a
plain member is ALSO a refusal — then assert THAT instead and comment why
(owner-full-access-by-default). Do not guess the repo's role config; observe
it and pin what is true.

### Step 4: Full gates

- `pnpm --filter auth-plugin test` → all pass.
- `pnpm run typecheck` && `pnpm run lint` → exit 0 (test file is typechecked).

## Test plan

- Four to five new tests in the existing file (Steps 1-3). No new helpers unless the file lacks a second-user membership helper — if you must add one, keep it local to the file.

## Done criteria

- [ ] New negative tests exist for create/list/update/delete and pass.
- [ ] `pnpm --filter auth-plugin test` exits 0.
- [ ] `git status` shows only `plugins/auth/tests/integration/api-keys.test.ts` modified.
- [ ] `docs/plans/README.md` status row updated.

## STOP conditions

Stop and report if:

- A non-member create SUCCEEDS (status 2xx) — that revives the original audit finding with HIGH confidence. Stop; do not "fix" it yourself.
- The test harness cannot authenticate two distinct users (report the helper inventory you found).
- The observed refusal is a harness artifact (e.g. 500s from a missing table) rather than an access decision.

## Maintenance notes

- These pins assert UPSTREAM library behavior (better-auth 1.7.x org-key access control). A future better-auth major bump that changes refusal semantics should update the pins deliberately — the comment in each test names the upstream mechanism.
- Reviewer: confirm no test asserts only "it throws something" — each pin names the status/code observed.
