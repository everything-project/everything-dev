# Plan 076: The host rate-limit identity defaults from the authored `ipAddress` config — zero operator action

> **Executor instructions**: Amendment to plan 069 (already implemented on this branch). Follow the steps; verify each. STOP conditions at the bottom.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: 069 (this branch)
- **Category**: security
- **Planned at**: commit `6525639b` (069 branch), 2026-11-27

## Why this matters

Plan 069 introduced `BOS_CLIENT_IP_HEADER` (env) as the host's trusted-IP
header, leaving the operator to set `BOS_CLIENT_IP_HEADER=cf-connecting-ip` on
the Railway service. That is a demanding, forgettable manual step. But the
authored config **already declares the answer**: `bos.app.ts:51` sets
`ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] }` in the auth plugin's
variables — and the host's resolved config carries auth variables
(`host/src/services/config.ts:110-117`: `...(config.auth.variables ?
{ variables: config.auth.variables } : {})`).

So the host limiter can default its trusted header from the same authored
source: runtime authors who declare `ipAddress` (as the root already does) get
correct host-side behavior with zero operator action; `BOS_CLIENT_IP_HEADER`
remains as an env override for anything unusual. The universal Dockerfile stays
clean — baking `ENV BOS_CLIENT_IP_HEADER=cf-connecting-ip` into it would trust
a client-suppliable header on child runtimes that are not behind Cloudflare,
resurrecting the exact spoofability bug 069 fixed.

## Current state (on this branch, post-069)

- `host/src/middleware/security.ts` — 069 added:
  - `:19` — `export const CLIENT_IP_HEADER = process.env.BOS_CLIENT_IP_HEADER?.trim() || "";`
  - `clientIpOf(headers, socketAddress, trustedHeader)` (pure), `clientKeyOf` delegating with `CLIENT_IP_HEADER`.
  - The middleware factory earlier reads `const config = yield* ConfigService;` (~:230) — `config` is the resolved `RuntimeConfig` and includes `config.auth?.variables`.
- `host/src/services/config.ts:110-117` — `auth: { name, url, entry, integrity, ...(config.auth.variables ? { variables: config.auth.variables } : {}) }`.
- `bos.app.ts:51` — auth variables contain `ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] }`.
- The `ipAddressHeaders` array semantics per Better Auth docs: the named
  header(s) are the ones the edge overwrites; the first (and with one entry,
  only) is the authoritative client address.

## Commands

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Host tests | `pnpm --filter host test` | all pass |
| Auth plugin tests | `pnpm --filter @everything-dev/auth-plugin test` | all pass except the pre-existing near.test.ts dyld failure |

## Scope

**In scope**:
- `host/src/middleware/security.ts` (derive the default; keep the env override)
- `host/tests/unit/security-client-ip.test.ts` (extend)
- `host/tests/integration/rate-limit.test.ts` (only if its stubbing needs the new default)

**Out of scope**: the Dockerfile, `bos.app.ts`, `plugins/auth/**`, the Railway/deploy train.

## Steps

### Step 1: Derive the default from authored config

In the middleware factory, after `const config = yield* ConfigService;`:

```ts
const authoredIpHeader =
  (config.auth?.variables as { ipAddress?: { ipAddressHeaders?: string[] } } | undefined)
    ?.ipAddress?.ipAddressHeaders?.[0]?.trim() ?? "";
export const CLIENT_IP_HEADER =
  process.env.BOS_CLIENT_IP_HEADER?.trim() || authoredIpHeader;
```

(Adapt the variable plumbing to the file's real structure — `CLIENT_IP_HEADER`
is currently a module-level const consumed by `clientKeyOf`; move it into the
factory's closure or pass it through so the authored value is available. Keep
`clientIpOf` pure. Precedence: env override wins, authored config next, empty =
socket fallback. Update the warn-once message to mention both sources — e.g.
"set BOS_CLIENT_IP_HEADER or author auth.variables.ipAddress in bos.app.ts".)

Watch the module-load order: a module-level `process.env` read cannot see the
authored config — the derivation must happen inside the factory where `config`
exists (this is the likely small refactor).

**Verify**: `pnpm run typecheck` → exit 0.

### Step 2: Tests

- Extend `security-client-ip.test.ts`: the factory-derived default — a test that
  constructs the middleware decision with an authored `ipAddressHeaders:
  ["cf-connecting-ip"]` and no env var → `clientIpOf` keys on
  `cf-connecting-ip`; env var still overrides; neither present → socket.
  (If `clientIpOf` stays pure, test the derivation helper you extract — e.g.
  `resolveTrustedIpHeader(env, authVariables)`.)
- Integration test in `rate-limit.test.ts` if it exercises the factory with a
  config — update stubbing only as needed.

**Verify**: targeted suites pass; full host suite passes.

### Step 3: Gates

- `pnpm run typecheck` && `pnpm run lint` → exit 0.
- Commit: `fix(host): rate-limit identity defaults from the authored ipAddress config` and **push to the PR branch** (this is sanctioned — the PR is open).

## Done criteria

- [ ] With no env var and the authored block present, the host limiter keys on the authored header (test proves it).
- [ ] Env override still wins (test).
- [ ] Full host suite + typecheck + lint exit 0.
- [ ] Only in-scope files changed; pushed to the PR branch.

## STOP conditions

- The resolved config does NOT carry `config.auth.variables` at the middleware (report the actual shape).
- Deriving inside the factory requires restructuring beyond moving a constant (report).
