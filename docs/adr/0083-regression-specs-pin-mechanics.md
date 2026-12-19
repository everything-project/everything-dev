# 0083 — Regression specs pin mechanics and journeys, never route inventories

Date: 2026-12-17
Status: Accepted

Depends on: the testing doctrine (`docs/agents/testing.md` — layers, naming, and the
"Assume covered" split), the composition map's parity guarantee
([ADR 0068](./0068-formal-verification-program.md) ledger; `packages/everything-dev/tests/unit/composition-map.test.ts`),
and the regression stack contract ([ADR 0009](./0009-regression-prod-mode-fixture.md)).
Refines the browser-suite half of plan 118 (`docs/plans/118-framework-only-regression-scope.md`);
its playwright-config projection and workflow halves remain open.

## Context

Issue #1787 ("tests: bad") challenged two specs and suspected more. The audit
confirmed the pattern is systemic. The browser regression suite
(`tests/regression/browser/specs`) grew by **enumeration and presence-checking**:

- `route-explorer.spec.ts` generated a test per composed leaf route per mode —
  signed-out clean, signed-out redirect, signed-in clean (~60 tests), re-run across
  three projects. The suite's cost scaled with every route added, and the routes it
  walked are exactly the ones allowed to change or disappear.
- Several specs asserted **page presence** ("the page loads", "the heading is
  visible") — assertions whose substance is a route still existing.
- Others characterized **product content**: landing copy, the docs reader's polish
  (prev/next, TOC anchors, copy affordances, search ranking), deploy-console form
  layouts, horizontal overflow of marketing pages at four widths. These pin
  characteristics of surfaces the framework does not own, so redesigns broke tests
  that prove nothing about composition.

Three costs: churn coupling (route churn multiplied tests; redesigns broke them),
duplicated evidence (the mechanics underneath — mount-guard redirects, session-cache
reloads, compose payload shape — are exhaustively pinned at the framework layer:
`mount-guards.test.ts`, `auth-guards.test.ts`, `composition-map.test.ts`), and wall
time (the enumerated legs dominated the serial browser run — 158 tests in start:ssr
before this decision).

## Decision

**The browser regression layer asserts exactly two things, and derives its fixtures
from the composition map:**

1. **Composition mechanics** — what the framework does: the compose payload, module
   loading, SSR/CSR rendering, mount guards, the deploy flow. Specs sample **one
   instance per route class** (core public, plugin public, authed-only mount) from
   the runtime map — never enumerate routes.
2. **Composed journeys** — user-visible arcs jsdom cannot reproduce (sign-in,
   device link, org switching, API keys, logout, the update banner).

**Banned in this layer:**

- **Route enumeration** — no test generated per composed route.
- **Page presence** — "the page loads / the heading is visible" as an assertion's
  substance.
- **Product characterization** — copy, layout details, and content-shape checks on
  app- or plugin-owned surfaces.

Ownership follows the surface. The framework's unit/ui suites own the mechanics
(route-id uniqueness lives in `composition-map.test.ts`; guard behavior in
`mount-guards.test.ts`). A plugin's own suite owns its feature behavior (the docs
read contract: `plugins/docs/tests/unit`). A rendered journey that needs the
composed stack is the only reason a browser spec exists. A spec's `/** */` header
names the mechanic or journey it pins, and [testing.md](../agents/testing.md)'s
naming rule applies — a test name states the guarantee or the issue, never the
route it visits.

Applied at this decision: 28 → 25 spec files; start:ssr 158 → 66 tests, start:csr
76 → 18, backcompat 158 → 66, dev:ssr 13 → 12 (414 → 171 test executions across the
five projects). `route-explorer` now samples one route per class; `mobile-native`
keeps the framework document contract (viewport meta, baseline styles) plus one
check on the framework scroll container; `docs-plugin` keeps three navigation
journeys (its read contract was already covered by the plugin's unit suite);
`deploys` keeps only the owner-gated rollback arc; presence-only tests in
`app-load`, `deploys-console`, and `api-client` were cut or merged;
`entry-surfaces`, `settings-api-keys`, and `auth-client` were deleted outright
(the `/start` payload logic they exercised was already unit-tested in
`ui/src/lib/agent-handoff.test.ts`; the API-key journey lives in `api-key-auth.spec.ts`;
login rendering is pinned by `csr-compose`).

## Consequences

**Positive.**

- Route churn no longer adds or breaks tests: a new route changes nothing here
  unless it introduces a new class.
- ~59% of browser test executions leave the matrix — roughly **2.5–3 minutes of
  serial wall time per full browser leg**, ~5–6 minutes across the legs that
  re-run the suite (start:ssr, start:csr, backcompat). Stack boot cost is
  unchanged — the savings are on the execution side, which is where the enumeration
  lived.
- Redesigns of product surfaces stop breaking framework CI.
- The evidence per green check gets sharper: each remaining spec names one mechanic
  or journey.

**Negative / accepted costs.**

- A route-specific rendering regression (one route broken, its class healthy) is
  caught only by the journey that visits it, or when it fails a sampled class
  sibling. The sampling window is deliberate: per-route coverage was the cost
  center this decision removes.
- Plugin-owned product journeys (deploys console flows, docs reader polish) now
  depend on those plugins' own suites. Until per-plugin test lanes exist (plan
  118's follow-up), that coverage is thinner than the deleted browser tests —
  accepted, because the deleted tests pinned presence, not behavior.

## References

- The issue: everything-project/everything-dev#1787.
- The rewritten specs: `tests/regression/browser/specs/` (`route-explorer.spec.ts`,
  `mobile-native.spec.ts`, `docs-plugin.spec.ts`, `deploys.spec.ts`,
  `deploys-console.spec.ts`).
- The framework-layer owners of the dropped evidence:
  `packages/everything-dev/tests/ui/mount-guards.test.ts`,
  `packages/everything-dev/tests/ui/auth-guards.test.ts`,
  `packages/everything-dev/tests/unit/composition-map.test.ts`,
  `plugins/docs/tests/unit/`, `ui/src/lib/agent-handoff.test.ts`.
- The doctrine entry: `docs/agents/testing.md` ("Writing a good regression test").
- Plan 118 (matrix dedup + churn wiring — open): `docs/plans/118-framework-only-regression-scope.md`.
