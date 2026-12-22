# Plan 070: Relay endpoint fails closed without a contract whitelist, and gains a per-user spend cap

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 6525639b..HEAD -- packages/better-near-auth/src/index.ts packages/better-near-auth/src/types.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S-M
- **Risk**: LOW (fail-closed only changes behavior for configurations that today have no protection)
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `6525639b`, 2026-11-27

## Why this matters

The gasless NEP-366 relay endpoint (session-gated) relays delegate actions and
the **Sponsor/relayer account pays the gas**. Two gaps, both in
`packages/better-near-auth/src/index.ts`:

1. The contract whitelist is skipped entirely when `whitelistedContracts` is
   unset/empty (:1793: `if (whitelistedContracts?.length)`), and the gas/deposit
   caps are optional too (:1802-1828). The host's mutation rate limiter exempts
   these paths by design (`host/src/middleware/security.ts:44`,
   `SENSITIVE_MUTATION_EXEMPT_PREFIXES` includes `/api/rpc/`), so on any runtime
   authored without a relayer whitelist, the sponsor pays gas to relay
   **arbitrary contracts** for any signed-in user, bounded only by the
   relayer's balance — the exact drain-then-spam gap ADR 0017's whitelist
   exists to close, silently reopened by the optional default.
2. There is **no per-user spend ceiling**. The gas-key fund endpoint has a
   per-user lifetime cap (`index.ts:2192-2209`, per ADR 0017); the relay path
   has none — the only backstop is better-auth's default limiter.

The root runtime sets a whitelist (`bos.app.ts:125`:
`whitelistedContracts: ["dev.everything.near"]`), so production root is covered
today — the finding is about the library's fail-open default for every other
runtime.

## Current state

- `packages/better-near-auth/src/index.ts:1791-1828` (verified):
  ```ts
  const relayerConfigForNetwork = getRelayerConfig(network);
  const whitelistedContracts = relayerConfigForNetwork?.whitelistedContracts;
  if (whitelistedContracts?.length) {
    if (!whitelistedContracts.includes(delegateAction.receiverId)) {
      throw new APIError("FORBIDDEN", {
        message: `Contract ${delegateAction.receiverId} is not whitelisted for relay`,
        status: 403,
      });
    }
  }
  // optional maxGasPerTransaction / maxDepositPerTransaction checks follow
  const result = await relayOnChain(payload, rState);
  await ctx.context.adapter.create({ model: "relayedTransaction", data: { userId: session.user.id, txHash: ..., ... } });
  ```
  The `relayedTransaction` record is created AFTER the relay (:1832-1840) —
  every relay is recorded with `userId`, which is what the cap counts.
- `packages/better-near-auth/src/types.ts:174` — relayer config schema:
  `whitelistedContracts: z.array(z.string()).optional()` (in the relayer
  settings object; read the surrounding block for the exact object shape before
  editing).
- The gas-key fund endpoint's per-user lifetime cap (`index.ts:2192-2209`) is
  the in-repo pattern to mirror (check + record, with the cap configurable in
  the same config block).
- Endpoint context: the handler has `session.user.id` in scope and
  `ctx.context.adapter` for DB reads.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Typecheck | `pnpm run typecheck:packages` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| better-near-auth tests | `pnpm --filter better-near-auth test` | all pass |
| Build (needed before integration tests) | `pnpm run build better-near-auth` | exit 0 (stale-dist is a known crash class per AGENTS.md) |

## Scope

**In scope**:
- `packages/better-near-auth/src/index.ts` (relay endpoint)
- `packages/better-near-auth/src/types.ts` (relayer config schema: new optional fields)
- test files under `packages/better-near-auth/src/` (co-located tests: `relayer.test.ts`, `near.test.ts` — extend these, match their style)

**Out of scope**:
- The gas-key fund endpoint and its cap (`index.ts:2110-2253`) — well-guarded; do not touch.
- `plugins/auth/src/**` — the plugin consumes the library; no plugin changes needed.
- Any change to the relay endpoint's request/response shape.

## Git workflow

- Branch: `advisor/070-relay-fail-closed`
- Conventional commits, e.g. `fix(better-near-auth): relay fails closed without a whitelist; add per-user relay cap`
- Do NOT push or open a PR.

## Steps

### Step 1: Fail closed on the missing whitelist

Replace the `if (whitelistedContracts?.length)` block with:

```ts
if (relayerConfigForNetwork) {
  const whitelisted = relayerConfigForNetwork.whitelistedContracts;
  if (!whitelisted?.length) {
    if (!options.allowUnlistedContracts) {
      throw new APIError("FORBIDDEN", {
        message:
          "Relay is configured for this network but no contract whitelist is set. " +
          "Configure relayer.whitelistedContracts, or set relayer.allowUnlistedContracts: true to opt in to unrestricted relay.",
        status: 403,
      });
    }
  } else if (!whitelisted.includes(delegateAction.receiverId)) {
    throw new APIError("FORBIDDEN", {
      message: `Contract ${delegateAction.receiverId} is not whitelisted for relay`,
      status: 403,
    });
  }
}
```

(`options` is the plugin's options object in scope in this handler — verify the
exact variable name from the surrounding code; `getNonce`/`options.*` usage at
`index.ts:1441` shows the pattern.)

### Step 2: Add the per-user relay cap

Add to the relayer config schema (`types.ts`, beside `whitelistedContracts`):

```ts
maxRelaysPerUserPerDay: z.number().int().positive().optional(),
```

In the relay handler, BEFORE the whitelist/cap checks (fail cheap), enforce it
when configured:

- Window start: `new Date(Date.now() - 24 * 60 * 60 * 1000)`.
- Count: `ctx.context.adapter` find on `relayedTransaction` where `userId`
  equals `session.user.id` and `createdAt` >= window start (check the adapter's
  API for the operator shape — `findMany` with a two-clause where is the safe
  choice; if the adapter exposes `count`, prefer it). Then compare with the cap
  and throw `APIError("FORBIDDEN", { message: "Relay cap reached for this user; try again later", status: 403 })`.
- Keep the existing post-relay `relayedTransaction` create unchanged — the cap counts recorded relays.

### Step 3: Tests

Extend `packages/better-near-auth/src/relayer.test.ts` / `near.test.ts`
(matching their existing harness — they already build plugin instances with
relayer config, see `relayer.test.ts:10` and `near.test.ts:959-1013`):

1. Relayer configured, whitelist absent, `allowUnlistedContracts` unset → relay refused with the config error.
2. Same but `allowUnlistedContracts: true` → relay proceeds.
3. Whitelist present, receiver not whitelisted → refused (existing behavior pinned).
4. `maxRelaysPerUserPerDay: 1` + one recorded relay → second relay refused with the cap error.
5. No relayer configured for the network → pre-existing behavior unchanged (find the existing test that covers "no relayer" and keep it green).

**Verify**: `pnpm --filter better-near-auth test` → all pass including 5 new cases.

### Step 4: Full gates

- `pnpm run typecheck:packages` && `pnpm run lint` → exit 0.
- `pnpm run build better-near-auth` → exit 0 (AGENTS.md: build before integration tests after touching this package).

## Test plan

- Five new cases in the co-located test files (list in Step 3).
- Structural pattern: `near.test.ts:959-1013` (config validation + relay refusals).

## Done criteria

- [ ] `grep -n "whitelistedContracts?.length" packages/better-near-auth/src/index.ts` returns no matches.
- [ ] `grep -n "allowUnlistedContracts\|maxRelaysPerUserPerDay" packages/better-near-auth/src/types.ts` matches both new fields.
- [ ] `pnpm --filter better-near-auth test` exits 0 with the five new cases.
- [ ] `pnpm run typecheck:packages` and `pnpm run lint` exit 0.
- [ ] `git status` shows only in-scope files modified.
- [ ] `docs/plans/README.md` status row updated.

## STOP conditions

Stop and report if:

- The excerpts do not match (especially if the relay handler's options variable is not named `options` — report the real name and the surrounding shape rather than guessing).
- The adapter cannot express "count relayedTransaction rows for user within window" without a new schema field (report; do not add tables).
- An existing test pins the fail-open behavior deliberately (report the test and its comment).

## Maintenance notes

- Root runtime already sets `whitelistedContracts` (`bos.app.ts:125`) — no root config change needed. Child runtimes with a relayer but no whitelist will now fail loud at relay time with a self-explanatory error; that is the intended posture change.
- If a future feature needs aggregate (all-user) spend ceilings, count against the same table — do not add a parallel ledger.
- Reviewer: verify the cap check reads BEFORE the on-chain relay (fail cheap) and the count window math is in milliseconds consistently.
