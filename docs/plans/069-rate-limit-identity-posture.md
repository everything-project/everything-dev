# Plan 069: Rate-limit identity stops trusting client-controlled forwarded headers by default

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 6525639b..HEAD -- host/src/middleware/security.ts plugins/auth/src/auth-instance.ts plugins/auth/src/auth-config.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S-M
- **Risk**: LOW-MED (behavior change for unconfigured deployments: they move from "spoofable identity" to "shared bucket"; root runtime needs one env var to keep per-client buckets)
- **Depends on**: none (coordinates with 068 — both touch `host/src/middleware/security.ts`; land 068 first if sequential)
- **Category**: security
- **Planned at**: commit `6525639b`, 2026-11-27

## Why this matters

The host's `clientKeyOf` (`host/src/middleware/security.ts:46-61`) takes the
**last hop of `X-Forwarded-For`** as the rate-limit identity whenever the
header is present, trusting a comment-level assumption ("the trusted proxy
appends the real client address as the LAST hop") that no deployment verifies.
On a direct-exposed host a client rotates the header → unlimited identity.
Conversely, behind an appending proxy chain (Cloudflare + Railway — the live
`everything.dev` topology, verified 2026-11-27 via the `server: cloudflare` +
`x-railway-*` response headers), the last hop is the proxy edge, so all clients
likely share one bucket per edge — both directions are wrong, and nothing fails
loud either way.

Better Auth's own docs (https://better-auth.com/docs/concepts/rate-limit —
"Connecting IP Address") define the industry-standard posture as a table:

| How requests reach your server | What to set |
|---|---|
| A proxy puts the client address in its own header | `ipAddressHeaders` with only that header |
| Proxies add addresses to `X-Forwarded-For` | `trustedProxies` with your proxies' addresses |
| Clients connect directly | `ipAddressHeaders: []` |

The root runtime already follows this for better-auth (`bos.app.ts:51` sets
`ipAddressHeaders: { ipAddressHeaders: ["cf-connecting-ip"] }` — Cloudflare's
authoritative edge header). This plan makes the **host's own limiters** follow
the same table, and fixes the auth plugin's unsafe *default*.

## Current state

- `host/src/middleware/security.ts:46-61` (verified):
  ```ts
  export function clientKeyOf(c: HonoContext): string {
    // The trusted proxy appends the real client address as the LAST hop;
    // earlier entries are client-controlled and must not be trusted as an
    // identity (rotating a spoofed first hop would mint unlimited keys).
    const forwarded = c.req.header("x-forwarded-for");
    if (forwarded) {
      const hops = forwarded.split(",");
      return hops[hops.length - 1]!.trim();
    }
    try {
      const info = getConnInfo(c);
      return info.remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
  }
  ```
  Used by both rate limiters (`:287, :297`). Env-style constants in this file
  are read from `process.env` with `Number(process.env.X) || default` (e.g.
  `:14-17`) — follow that pattern for the new knob.
- `plugins/auth/src/auth-instance.ts:148-155` (verified):
  ```ts
  export function compactIpAddress(
    ipAddress: AuthIpAddressConfig | undefined,
  ): { ipAddressHeaders: string[] } & { trustedProxies?: string[] } {
    return {
      ipAddressHeaders: ipAddress?.ipAddressHeaders ?? ["x-forwarded-for"],
      ...(ipAddress?.trustedProxies?.length ? { trustedProxies: ipAddress.trustedProxies } : {}),
    };
  }
  ```
  Call site `:599` (`ipAddress: compactIpAddress(config.ipAddress)`) sits under
  a comment block (:588-594) that explains the trust boundary — note the
  sentence "The default trusts the standard forwarded header; deployments
  without a proxy are unaffected (the header is absent and the fallback
  applies)" appears **twice** (duplicated lines); the rewrite removes the
  duplication.
- `plugins/auth/src/auth-config.ts:64-71` — the authored-config guidance
  already tells runtime authors to name a single trusted header or use
  `trustedProxies`; the default is what contradicts it.
- Better Auth built-ins to lean on (do NOT reimplement): IPv6 normalization,
  IPv4-mapped-IPv6 conversion, and /64-subnet limiting are automatic
  (docs: "IPv6 Address Support").

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Host tests | `pnpm --filter host test` | all pass |
| Auth plugin tests | `pnpm --filter auth-plugin test` (workspace name per `plugins/auth/package.json` — verify with `pnpm ls -r --depth -1`) | all pass |

## Scope

**In scope**:
- `host/src/middleware/security.ts` (clientKeyOf + a new env knob)
- `plugins/auth/src/auth-instance.ts` (compactIpAddress default + comment)
- `plugins/auth/src/auth-config.ts` (guidance comment wording only)
- `host/tests/unit/security-client-ip.test.ts` (create)
- the auth plugin unit test covering `compactIpAddress` (co-locate or create `plugins/auth/tests/unit/ip-address.test.ts` — match the existing test layout: `plugins/auth/tests/{unit,integration}/`)

**Out of scope**:
- Any change to `RATE_LIMIT_*` window/max constants.
- The CORS/CSRF middleware (plan 068).
- `bos.app.ts` — the root runtime already configures the trusted header correctly for better-auth.
- Deploy-time env changes: the operator sets `BOS_CLIENT_IP_HEADER=cf-connecting-ip` on the host service environment (Railway). Note it in the report; do not commit infra changes.

## Git workflow

- Branch: `advisor/069-rate-limit-identity`
- Conventional commits, e.g. `fix(host): rate-limit identity from a configured trusted header, not forwarded hops`
- Do NOT push or open a PR.

## Steps

### Step 1: Host — configurable trusted identity header

In `host/src/middleware/security.ts`:

1. Add `const CLIENT_IP_HEADER = process.env.BOS_CLIENT_IP_HEADER?.trim() || "";` near the other env constants (or an equivalent Effect `Config` read if this file's style requires it — match `:14-17`).
2. Rewrite `clientKeyOf`:
   - If `CLIENT_IP_HEADER` is set and the request carries it (non-empty after trim) → return that value.
   - Else → return the socket address (`getConnInfo` path, unchanged).
   - **Never read `x-forwarded-for` again.** Update the comment to state the posture: the trusted header must be set by the edge (it replaces any client-sent value — Better Auth docs table row 1); absent configuration means socket identity, which is safe against spoofing and degrades to per-socket buckets behind a proxy (Better Auth's documented row-3 trade-off, plus a first-time warning log — mirror that: `logger.warn` once when a socket fallback identity is used while `CLIENT_IP_HEADER` is empty in production, so misconfiguration surfaces).
3. Keep the `unknown` fallback.

**Verify**: `pnpm run typecheck` → exit 0.

### Step 2: Auth plugin — safe default

In `plugins/auth/src/auth-instance.ts`, change the `compactIpAddress` default
from `?? ["x-forwarded-for"]` to `?? []`, and rewrite the (:588-594) comment to
say: unset config = no forwarded-header trust (socket fallback; behind a proxy
this is a shared bucket by Better Auth's documented behavior — deployments
behind ingress MUST name their trusted header or list trusted proxies, per
`auth-config.ts` guidance). Remove the duplicated sentence.

In `plugins/auth/src/auth-config.ts:64-71`, adjust the guidance wording if it
references the old default.

**Verify**: `pnpm run typecheck` → exit 0.

### Step 3: Tests

- `host/tests/unit/security-client-ip.test.ts`:
  1. `BOS_CLIENT_IP_HEADER=cf-connecting-ip` + request carries it → that value is the identity.
  2. Header configured but absent on the request → socket fallback (stub `getConnInfo` or test via the exported function with an injected info provider — extract the logic into an exported `clientIpOf(headers: Record<string,string|undefined>, socketAddress: string, trustedHeader: string): string` pure function to make this testable, and have `clientKeyOf` delegate).
  3. No configuration + `x-forwarded-for: 1.2.3.4` present → socket address is used, **the spoofed header is ignored** (the regression this plan fixes).
- Auth plugin unit test: `compactIpAddress(undefined)` → `{ ipAddressHeaders: [] }`; `compactIpAddress({ ipAddressHeaders: ["cf-connecting-ip"] })` → unchanged shape; `trustedProxies` passthrough preserved.

**Verify**: `pnpm --filter host test -- security-client-ip` → pass; auth plugin unit test → pass.

### Step 4: Full gates

- `pnpm --filter host test` → all pass (a test may pin `clientKeyOf`'s old XFF behavior — update the expectation, name it in NOTES).
- Auth plugin suite → all pass.
- `pnpm run typecheck` && `pnpm run lint` → exit 0.

## Test plan

- New host unit tests (Step 3's three cases) and auth plugin unit tests (three cases).
- Structural pattern: nearest existing unit tests in each workspace.

## Done criteria

- [ ] `grep -n "x-forwarded-for" host/src/middleware/security.ts plugins/auth/src/auth-instance.ts` returns no matches.
- [ ] `grep -n "BOS_CLIENT_IP_HEADER" host/src/middleware/security.ts` matches the new knob.
- [ ] Both test files exist and pass; full suites pass.
- [ ] `pnpm run typecheck` and `pnpm run lint` exit 0.
- [ ] `git status` shows only in-scope files modified.
- [ ] `docs/plans/README.md` status row updated.

## STOP conditions

Stop and report if:

- The excerpts do not match the live code.
- `clientKeyOf`'s socket path cannot be made injectable without restructuring the middleware (report what you found; do not redesign the middleware).
- The auth plugin suite relies on the `x-forwarded-for` default in a way a default change breaks beyond the two touched files.

## Maintenance notes

- Operator follow-up (not in scope): set `BOS_CLIENT_IP_HEADER=cf-connecting-ip` on the everything.dev host service so the host limiters regain per-client buckets behind Cloudflare.
- Behavior change to flag in release notes: unconfigured runtimes behind proxies now share one bucket per socket instead of per (spoofable) header value.
- Reviewer: confirm no code path still reads `x-forwarded-for`.
