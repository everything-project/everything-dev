# Plan 068: CORS reflects only trusted origins — kill the unconditional HTTPS wildcard

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 6525639b..HEAD -- host/src/middleware/security.ts host/src/services/binding-resolver.ts host/src/utils/origin-match.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (real tenant UIs on custom domains must keep working; validate the allow rule broadly before declaring done)
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `6525639b`, 2026-11-27
- **Live confirmation**: on 2026-11-27, `https://everything.dev` was probed with `Origin: https://attacker-probe.example` and responded `access-control-allow-origin: https://attacker-probe.example` + `access-control-allow-credentials: true` on both preflight (OPTIONS) and GET. The wildcard is live in production.

## Why this matters

`host/src/middleware/security.ts:277` returns the request origin as an allowed
CORS origin for **any** `https://` origin, with `credentials: true` at :281.
The configured `CORS_ORIGIN` allow-list (:276) is therefore dead code in
production — any HTTPS site is treated as allowed-origin with credentialed
semantics. Today the blast radius is bounded by `SameSite=lax` session cookies
(`plugins/auth/src/auth-instance.ts:584-587`), but the configuration removes the
browser's origin gate entirely: any future cookie-attribute change or non-cookie
credential silently rides an allow-everything CORS policy.

Tenant UIs on custom domains legitimately need credentialed cross-origin calls
to the shared API — so the fix is NOT dropping credentials; it is deriving the
allowed set from the same trust surface the platform already has: the gateway
domain, the configured `CORS_ORIGIN` list, and active tenant bindings
(`BindingResolver`, already cached with a 30s TTL).

This plan also lands a one-block documentation note on the tenant-bindings
consumer contract (private audit finding SEC-09): when the
`/api/tenants/bindings` route ships, it must self-gate.

## Current state

- `host/src/middleware/security.ts` — the host's security middleware factory (a RuntimePlugin). Verified excerpts:
  - `:230-245` — the factory reads `ConfigService`, `NODE_ENV`, `readCorsOrigins` (env `CORS_ORIGIN`, comma-separated, from `host/src/services/config.ts:18-28`), then:
    ```ts
    const allowedOrigins =
      corsOrigins.length > 0
        ? corsOrigins
        : [config.host?.url ?? "", ...(uiConfig.url ? [uiConfig.url] : [])];
    ```
  - `:273-282` — the defect:
    ```ts
    const corsHandler: MiddlewareHandler = cors({
      origin: (origin) => {
        if (!origin) return "*";
        if (allowedOrigins.some((entry) => originMatches(entry, origin))) return origin;
        if (origin.startsWith("https://")) return origin;   // <-- the unconditional wildcard
        if (isDev && origin.startsWith("http://")) return origin;
        return null;
      },
      credentials: true,
    });
    ```
  - `:44` — `SENSITIVE_MUTATION_EXEMPT_PREFIXES` (do not touch).
- `host/src/utils/origin-match.ts` — `originMatches(pattern, origin)` already supports glob patterns (`*`, `?`); a pattern like `https://*.example.com` matches protocol-exact subdomains. **The allow rule can be expressed entirely with existing primitives.**
- `host/src/services/binding-resolver.ts` — `createBindingResolver(config)` returns `{ resolve(hostname): Promise<TenantBinding | null>, clear() }`. Bindings are keyed by hostname (`mapBindingsByHostname`, :92-103), cached 30s, and only `status: "active"` bindings should grant CORS. `fetchBindingsFromApi` (:56-86) performs an unauthenticated `fetch` of `${apiUrl}/api/tenants/bindings`.
- `host/src/program.ts:125` — the middleware is mounted `app.use("/*", security.cors)`.
- Reference for the trust model this aligns with: Better Auth validates origins against `trustedOrigins` (wildcards + dynamic lists) on its own endpoints — see https://better-auth.com/docs/reference/security (Trusted Origins section). The host's CORS surface should mirror that trust set, not exceed it.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install (fresh worktree) | `pnpm install` | exit 0 (runs the Effect toolchain self-heal — may take minutes) |
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Host tests | `pnpm --filter host test` | all pass (script pins NODE_ENV=production) |

## Scope

**In scope** (the only files you should modify):
- `host/src/middleware/security.ts`
- `host/src/services/binding-resolver.ts` (documentation comment only — see Step 4)
- `host/tests/unit/security-cors.test.ts` (create)
- `host/tests/unit/binding-resolver.test.ts` (only if it already exists — extend, do not restructure)

**Out of scope** (do NOT touch, even though they look related):
- `plugins/auth/src/auth-instance.ts` — better-auth's own `trustedOrigins` wiring is correct as-is; a dynamic shared origin source is a deliberate follow-up, not this plan.
- `host/src/utils/origin-match.ts` — the matcher works; do not change its semantics.
- The CSRF middleware and rate-limit middleware in the same file (plan 069 owns the rate-limit identity change).
- Any change to the response shape or headers other than the CORS decision itself.

## Git workflow

- Branch: `advisor/068-cors-allowlist`
- Commit per step; conventional style, e.g. `fix(host): reflect CORS origins only from the trusted origin set`
- Do NOT push or open a PR.

## Steps

### Step 1: Extract the origin decision into a testable pure function

In `host/src/middleware/security.ts`, add an exported function (keep it near the
cors factory):

```ts
export async function resolveCorsOrigin(
  origin: string | undefined,
  ctx: {
    allowedOrigins: string[];
    isDev: boolean;
    gatewayId: string;            // lowercase gateway hostname, e.g. "everything.dev"
    bindingLookup: (hostname: string) => Promise<TenantBinding | null>;
  },
): Promise<string | null | "*">
```

Decision order (first match wins):
1. No origin header → `"*"` (unchanged from today).
2. Same-host origin (origin hostname equals the request's `Host` hostname) → allowed. The existing CSRF middleware already special-cases this at `security.ts:263-267`; duplicating the rule here keeps CORS and CSRF consistent.
3. `allowedOrigins.some((entry) => originMatches(entry, origin))` → allowed.
4. Origin hostname is the gateway itself or a subdomain of it: `originMatches(\`https://*.\${gatewayId}\`, origin)` or `originMatches(\`https://\${gatewayId}\`, origin)` → allowed.
5. `bindingLookup(originHostname)` resolves to a binding with `status === "active"` → allowed.
6. Dev affordance (unchanged): `isDev && origin.startsWith("http://")` → allowed.
7. Otherwise → `null`.

**Verify**: `pnpm run typecheck` → exit 0 (function not yet wired).

### Step 2: Wire the resolver into the cors factory

In the cors factory body (after `allowedOrigins` is built, around :245):

- Construct `const bindingResolver = createBindingResolver(config)` (import from `../services/binding-resolver`). Reuse one instance per middleware construction; its own cache makes repeated `resolve()` calls cheap (30s TTL).
- Determine `gatewayId` the same way the resolver does: `resolveDomain(config.domain, config.host.url).toLowerCase()` — import `resolveDomain` from `../utils/normalize` (the resolver's `resolveGatewayId` at `binding-resolver.ts:88-90` is the pattern; if that helper is not exported, export it and reuse it rather than duplicating).
- Replace the cors factory's inline `origin` callback with a call to `resolveCorsOrigin` (hono's `cors` accepts an origin function; **first check hono's implementation**: `grep -n "origin" node_modules/hono/dist/middleware/cors/index.js` — if the function's return value is awaited, pass `resolveCorsOrigin` directly. If hono does NOT await it, do not rely on it: keep `cors({...})` only if you can make the decision synchronous, otherwise implement the headers directly in a custom async middleware (set `access-control-allow-origin`, `access-control-allow-credentials: true`, methods/headers passthrough, `Vary: Origin`, short-circuit OPTIONS preflight with 204) and delete the `cors` import. Document which path you took in NOTES.
- Keep `credentials: true`.

**Verify**: `pnpm run typecheck` → exit 0.

### Step 3: Test the decision matrix

Create `host/tests/unit/security-cors.test.ts` (model structure after an
existing `host/tests/unit/*.test.ts` file — vitest, same import style). The
function is pure and takes `bindingLookup` — no HTTP needed. Cases (each an
explicit `expect`):

1. No origin → `"*"`.
2. Origin in `allowedOrigins` exactly → reflected.
3. Origin in `allowedOrigins` via glob entry (`https://*.example.com`) → reflected.
4. Arbitrary `https://attacker-probe.example`, not listed, no binding, not gateway subdomain → **`null`** (this is the regression this plan exists for).
5. Gateway itself (`https://everything.dev` with `gatewayId: "everything.dev"`) → allowed.
6. Gateway subdomain (`https://tenant.everything.dev`) → allowed.
7. Active binding hostname → allowed (stub `bindingLookup` to return `{ status: "active", ... }`).
8. Binding with `status: "pending"` or `"suspended"` → `null`.
9. `isDev: true` + `http://localhost:3003` → allowed; `isDev: false` + same → `null`.

**Verify**: `pnpm --filter host test -- security-cors` → all pass.

### Step 4: Document the tenant-bindings trust expectation

In `host/src/services/binding-resolver.ts`, extend the doc comment above
`fetchBindingsFromApi` (:56) with:

> The consumer of this endpoint treats its payload as tenant authorization data
> (allowUiOverrides / allowBackendOverrides / allowSsr / status). When a runtime
> ships `/api/tenants/bindings`, the route MUST self-gate to trusted internal
> callers (loopback bind or a shared internal token that this fetch sends) —
> the resolver currently sends no credential by design of the local dev path,
> so the future route's own gate is the trust boundary. (Private audit
> finding, 2026-11-27.)

Comment only — no behavior change.

**Verify**: `pnpm run lint` → exit 0.

### Step 5: Full gates

- `pnpm --filter host test` → all pass (the change may break existing cors tests; if an existing test pins the old wildcard behavior, update that test's expectation to the new rule and name it in NOTES).
- `pnpm run typecheck` && `pnpm run lint` → exit 0.

## Test plan

- New: `host/tests/unit/security-cors.test.ts` (Step 3's nine cases).
- Existing host middleware/security tests must pass; any pinning the old behavior gets its expectation corrected, not deleted.

## Done criteria

- [ ] `grep -n 'startsWith("https://")' host/src/middleware/security.ts` returns no matches (the wildcard is gone).
- [ ] `pnpm --filter host test` exits 0 including the nine new cases.
- [ ] `pnpm run typecheck` and `pnpm run lint` exit 0.
- [ ] `git status` shows only in-scope files modified.
- [ ] `docs/plans/README.md` status row updated.

## STOP conditions

Stop and report back (do not improvise) if:

- The code excerpts in "Current state" do not match the live files.
- Hono's `cors` neither awaits async origin functions nor can be replaced cleanly without breaking other middleware ordering (Step 2's decision point).
- An existing test hard-pins the wildcard in a way that updating it would weaken a different guarantee.
- You discover tenant UIs rely on origins that neither the gateway pattern, the configured list, nor bindings cover (that is a product decision, not an executor one).

## Maintenance notes

- When the `/api/tenants/bindings` route ships, its internal gate (Step 4's note) becomes load-bearing for CORS too — the resolver is now on the trust path for two consumers.
- A follow-up worth considering: share one origin-trust source between the host CORS decision and better-auth's `trustedOrigins` (dynamic function form, per Better Auth docs) so the two planes cannot drift.
- Reviewer: scrutinize the decision ORDER in `resolveCorsOrigin` — a wrong order (e.g. dev check before allow-list) can silently widen production behavior.
