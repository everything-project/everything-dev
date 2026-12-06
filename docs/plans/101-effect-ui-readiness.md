# Plan 101: Effect UI readiness — the renderer evaluation, its residuals, and the swap trigger

> **Executor instructions**: This plan is a record plus independent residuals, not one
> ordered build. Read "What already landed" before touching anything — four of the seven
> original tickets are done and must not be redone. The residuals may be executed in any
> order, opportunistically. The plan closes only when ADR 0050's revisit triggers fire
> (then a renderer-swap ADR supersedes it) or the readiness direction is abandoned.
>
> **Drift check (run first)**: `git diff --stat c996fdc3..HEAD -- ui/src/lib/queries ui/src/lib/errors.ts ui/package.json docs/agents/testing.md plugins/registry/src/contract.ts`
> Compare against "What already landed" below; on a mismatch, re-verify the premise of
> the residual you are about to execute.

## Status

- **Priority**: P3 (readiness; not launch-gated)
- **Effort**: S per residual
- **Risk**: LOW — no renderer change; seams and dead-dependency removal only
- **Depends on**: ADR 0050 (accepted; amended by ADR 0060), ADR 0037 (shared singletons)
- **Category**: architecture / ui readiness
- **Planned at**: commit `c996fdc3`, 2026-12-06
- **Re-enters when**: a second renderer is in scope — `@effect/ui` publishes to npm with
  SemVer (Renovate- and `minimumReleaseAge`-gateable), or the platform commits to native
  clients (ns-effect-ui)

## Why this record exists

ADR 0050 evaluated [Effect-TS/ui](https://github.com/Effect-TS/ui) (`@effect/ui`, an
Elm-architecture frontend on Effect v4: `Schema` models, tagged messages, pure `update`,
`Query` data access, Layer-provided services, host-agnostic DOM/terminal/native
renderers) and [nstudio/ns-effect-ui](https://github.com/nstudio/ns-effect-ui)
(NativeScript/MasonKit hosts for it) as a possible future UI renderer. It decided not to
adopt now, and named the seams worth preparing because they pay off regardless of a
swap. The ADR's Context cited `.scratch/effect-ui-readiness/OVERVIEW.md`; `.scratch/` is
the local sprint ledger (gitignored, never published), and that ledger no longer exists.
This plan is its durable replacement: the evaluation summary, what has since landed, and
the residuals still worth doing.

## The evaluation, in brief

**Not now.** `@effect/ui` is experimental — not published on npm (verified 2026-12-06:
`npm view @effect/ui` is a 404), installed from pkg.pr.new snapshots pinned to commit
SHAs — and it requires `exactOptionalPropertyTypes`, which this repo does not enable.
ns-effect-ui targets native platforms the framework does not ship; it stays a watchlist
item, and only its platform-layer pattern (host-agnostic `Context.Service` definitions
with per-host implementations) is borrowable today.

**The direction is coherent.** The backend is Effect v4-first (contract → handlers →
services, ADR 0031); the agent-first thesis wants renderer-neutral logic; and Module
Federation composes remotes by bytes at named positions, so the renderer is composition
metadata rather than architecture (ADR 0050 §1). A swap would concentrate its cost in
five places: the contract language, data access inline in components, logic inlined in
`.tsx`, the jsdom component-test layer, and React-shaped auth/i18n bindings. Three are
fixable with zero renderer risk, because the machinery is already renderer-neutral.

**What would make the swap real**: `@effect/ui` on npm with SemVer; an Effect UI router
at TanStack parity (guards, search-param validation, route masking); an i18n story
replacing Lingui; `ui-kit` accessibility maturity versus base-ui/Radix. None are true
today, so this plan prepares and waits.

## What already landed (do not redo)

| Original ticket | Outcome | Where it lives |
|---|---|---|
| 01 — Effect Schema contract pilot (`plugins/registry`) | Done, and generalized: Standard Schema v1 is the contract seam; the wrapped validate+jsonSchema bridge is one framework export; parity tests guard the `{}` degradation | [ADR 0060](../adr/0060-standard-schema-contracts.md), `every-plugin/schema`, `plugins/registry/src/__tests__/contract-parity.test.ts` |
| 02 — Query seam consolidation | Done: every server read flows through `queryOptions` factories; zero inline `useQuery({...})` literals remain | `ui/src/lib/queries/*`, AGENTS.md "API Client Usage" |
| 04 — Test-shape guidance | Done: the survives-a-renderer-swap table and the extract-logic-first rule | [testing doctrine](../agents/testing.md) §Test shape, AGENTS.md test-value rules |
| 07 — Dead `zustand` dependency | Done: removed; the transitive copy via `@pingpay/onramp-sdk` → `@wagmi/core` is untouched by that change | `ui/package.json` |

## Residuals

### 1. Pure-logic extraction (original ticket 03)

State transitions and derived computations belong in renderer-free modules (no React
import) tested in Node, so a swap rewrites views, not logic. The pattern is already
established — `ui/src/lib/{slug,team-workspace,synthetic-email,workspace-synchronization,agent-handoff}.ts`
each carry Node tests, and routes keep pure modules beside them (`-thing-votes.ts`,
`-thing-list.ts`, `-thing-form.ts`). This is opportunistic, not a sweep: extract when a
route is touched and the logic is separable.

**Acceptance**: the extracted module imports no React; its Node test names the failure
modes first (per the testing doctrine); the route keeps only rendering and hook wiring.

### 2. Client error taxonomy (original ticket 06)

Today error surfaces copy `error.message` (9 `toast.error` sites) — but oRPC v2 does not
transport undefined-error messages, so copy is not reliable across the client/server
boundary. Plan [009](./009-error-taxonomy-unification.md) owns the server-side taxonomy
(TODO); the UI half is this residual: a renderer-free module mapping tagged error codes
to `{ message, retryable, severity }`, consumed by mutation `onError` handlers, with an
unknown-code fallback that never surfaces a raw message.

**Acceptance**: routes and components branch on `code`, never on message text; the
mapping module has Node tests for known codes, unknown codes, and non-oRPC throws.

### 3. Dead-dependency sweep (replaces original ticket 05)

Ticket 05 audited the bridge components a swap must keep — the imperative DOM islands
(leaflet, near-connect, onramp). Re-verified at `c996fdc3`: none of those integrations
remain in `ui/src` (the deployment plane moved to `plugins/deployments`; onramp and
leaflet are imported nowhere in the repo). The bridge-audit premise is void; the residue
is that `leaflet`, `@types/leaflet`, `@pingpay/onramp-sdk` and `@pingpay/onramp-types`
are still declared direct dependencies of `ui` with zero imports.

**Acceptance**: the four declarations are removed; `pnpm --filter ui why leaflet` and
`pnpm --filter ui why @pingpay/onramp-sdk` show no requirer; typecheck and the ui suite
stay green. When a genuine imperative island appears later, it gets its own audit — the
bridge question is real, it just has no subjects today.

## Explicit non-goals (ADR 0050 §5)

- No renderer-abstraction layer over React — an abstraction with one implementation is a
  permanent tax.
- No `exactOptionalPropertyTypes` enablement (required by `@effect/ui`; stays on the
  trigger list).
- No state-store migration (there is no store; `zustand` is gone).
- No scaffold, skills, or runtime-map mechanism work until a second renderer exists.

## Verification

- `pnpm run typecheck` — all workspaces plus the three framework packages.
- `pnpm --filter ui test` — the ui suite, including the moved seam tests.
- `pnpm run lint` — Biome, Effect rules, comment budget.
- Audit greps: `grep -rn "useQuery({" ui/src --include=*.tsx` returns 0;
  `grep -rn "error.message" ui/src` shrinks as residual 2 lands.
