# Plan 072: Stop persisting write-only server-issued SIWN nonces — make the docs true

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 6525639b..HEAD -- packages/better-near-auth/src/index.ts packages/better-near-auth/src/client.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P3
- **Effort**: S
- **Risk**: LOW (removes write-only dead state; no enforced behavior changes)
- **Depends on**: none
- **Category**: security (decision-drift / defense-in-depth honesty)
- **Planned at**: commit `6525639b`, 2026-11-27

## Why this matters

Commit #824 introduced "server-issued nonces": the `/near/nonce` endpoint
persists the issued nonce in verification storage — but **nothing ever reads
those records**. Verify (`/near/verify`) enforces replay defense through two
other mechanisms: a global single-use reserve on `siwn-nonce:{hash}` and an
embedded-timestamp freshness check. The persisted records are write-only dead
state, and the docs/description overstate what the code enforces ("server-issued
nonces" implies verify binds the presented nonce to something the server issued
— it does not).

Replay defense HOLDS today (reserve + freshness), so this is not an open hole —
it is code-and-doc drift that will mislead the next auditor. The chosen fix
(deliberated with the maintainer, 2026-11-27): **stop persisting, reword the
docs** — Option A (enforce issuance binding at verify) was considered and
deferred because the client has a local-nonce fallback
(`packages/better-near-auth/src/client.ts:517-543`) that enforcement would have
to resolve first, and the binding adds no practical security (the nonce is
inside the signed message; account identity is enforced by the signature).

## Current state

- `packages/better-near-auth/src/index.ts:1441-1451` (verified) — the
  write-only persistence inside the `/near/nonce` endpoint:
  ```ts
  const nonce = options.getNonce ? await options.getNonce() : generateNonce();
  const nonceString = hex.encode(nonce);
  await ctx.context.internalAdapter.createVerificationValue({
    identifier: accountId ? `siwn:${accountId}:${networkId}` : `siwn:pending:${networkId}`,
    value: nonceString,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000),
  });
  return ctx.json(NonceResponse.parse({ nonce: nonceString }));
  ```
- Verify path (`index.ts:1498-1600`, verified): enforces recipient match,
  signature validity, account-id match, then the single-use reserve:
  ```ts
  const reserved = await ctx.context.internalAdapter.reserveVerificationValue({
    identifier: `siwn-nonce:${nonceHash}`, ...
  });
  if (!reserved) { throw new APIError("UNAUTHORIZED", { message: "Unauthorized: Nonce already used (replay attack detected)", ... }); }
  ```
  plus the embedded-timestamp freshness check (`:151-167, :195-198` per the
  audit; verify the exact location when editing).
- Repo-wide grep (audit, verified): `siwn:` / `siwn:pending:` identifiers have
  exactly ONE reference — the write at :1446. No reader exists.
- `packages/better-near-auth/src/client.ts:517-543` (verified):
  `fetchServerNonce` falls back to a locally generated nonce when `/near/nonce`
  is unavailable (`serverIssued: false`).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Typecheck | `pnpm run typecheck:packages` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| better-near-auth tests | `pnpm --filter better-near-auth test` | all pass |
| Docs link check | `pnpm run docs:check` | exit 0 |

## Scope

**In scope**:
- `packages/better-near-auth/src/index.ts` (the `/near/nonce` endpoint + any doc comment describing issuance)
- `packages/better-near-auth/src/client.ts` (comment wording only, if any describes "server-issued")
- docs/comment wording repo-wide where "server-issued nonces" appears (`grep -rn "server-issued" --include='*.md' --include='*.ts' .` — exclude `node_modules`, `repos/`, `docs/plans/done/`, `.changeset/`)

**Out of scope**:
- The verify path's reserve/freshness logic — it is correct; do not touch.
- The client fallback behavior (`serverIssued` flag consumers) — behavior unchanged.
- Adding issuance enforcement (Option A — recorded as deferred in Maintenance notes).

## Git workflow

- Branch: `advisor/072-siwn-nonce-truthfulness`
- Conventional commits, e.g. `fix(better-near-auth): drop write-only SIWN nonce records; docs say server-clock nonces`
- Do NOT push or open a PR.

## Steps

### Step 1: Remove the write-only persistence

In the `/near/nonce` endpoint (`index.ts` around :1441-1451), delete the
`createVerificationValue` block. Keep `options.getNonce`/`generateNonce`, the
hex encoding, and the response exactly as-is. If a comment nearby claims the
nonce is "stored" or "issued and tracked", correct it.

**Verify**: `pnpm run typecheck:packages` → exit 0.

### Step 2: Verify nothing regressed

- `grep -rn "siwn:pending\|siwn:" packages/better-near-auth/src/index.ts` → only the `siwn-nonce:{hash}` reserve identifier remains (different prefix — the grep will still match `siwn-nonce`; confirm no bare `siwn:` or `siwn:pending:` records remain).
- `pnpm --filter better-near-auth test` → all pass (a test may assert the verification record was created — update that assertion to the new behavior and name it in NOTES; do not delete the test).

### Step 3: Reword the docs

- Repo-wide: `grep -rn "server-issued" --include='*.md' --include='*.ts' . | grep -v node_modules | grep -v repos/ | grep -v 'docs/plans/done/'` — update each hit to say "server-clock nonces; replay defense = single-use reserve + 15-minute freshness". Include the endpoint's own doc comment and any docs page describing the SIWN flow.
- `pnpm run docs:check` → exit 0.

### Step 4: Full gates

- `pnpm --filter better-near-auth test`, `pnpm run typecheck:packages`, `pnpm run lint` → exit 0.
- `pnpm run build better-near-auth` → exit 0 (build-before-integration rule).

## Test plan

- Existing suite must stay green with the persistence removed; update any assertion that required the record (NOTES the change).
- No new tests required — the removed behavior had no observable contract. If the suite has a nonce-endpoint test, confirm it still passes asserting only the response shape.

## Done criteria

- [ ] `grep -n "createVerificationValue" packages/better-near-auth/src/index.ts` no longer matches inside the `/near/nonce` endpoint (the verify path's `reserveVerificationValue` remains).
- [ ] No bare `siwn:{accountId}` / `siwn:pending:` identifiers written anywhere.
- [ ] Repo-wide "server-issued" wording updated; `pnpm run docs:check` exit 0.
- [ ] Full package suite + typecheck + lint exit 0.
- [ ] `git status` shows only in-scope files modified.
- [ ] `docs/plans/README.md` status row updated.

## STOP conditions

Stop and report if:

- You find a READER of the `siwn:`/`siwn:pending:` identifiers anywhere (that would invalidate this plan's premise — report the file and line).
- A test or runtime behavior depends on the persisted record beyond its creation.
- The freshness check referenced in "Current state" is not where described (report the actual location).

## Maintenance notes

- Deferred Option A (stronger invariant): verify consumes a live issued record matching the presented nonce, atomically with the single-use reserve. Prerequisite: resolve the client's local-nonce fallback (`client.ts:517-543`) — either drop it or have verify accept both modes explicitly. Revisit only if a threat model needs issuance binding (e.g. a relying party that treats "server issued" as meaningful).
- Reviewer: confirm the verify path is untouched and the docs no longer overstate enforcement.
