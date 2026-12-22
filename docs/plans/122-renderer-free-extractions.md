# Plan 122: Extract renderer-free logic per ADR 0050 — logo fallback, live-stream buffer

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 4e01e0d15..HEAD -- ui/src/components/logo.test.tsx ui/src/components/logo.tsx ui/src/routes/_authenticated/_dashboard/things`
> On any mismatch with the excerpts below, STOP.

## Status

- **Priority**: P2
- **Effort**: S (item 1) / M (item 2)
- **Risk**: LOW — both extractions keep every existing assertion, one layer down
- **Depends on**: none
- **Category**: tests
- **Planned at**: commit `4e01e0d15`, 2026-12-16
- **Governing doctrine**: `docs/agents/adr/0050-renderer-agnostic-ui-readiness.md`
  — state transitions and derived computations live in renderer-free modules
  with zero React imports; jsdom component tests need a stated React-specific
  reason (hook wiring, portal behavior). The two surviving layers in a renderer
  swap: node tests of renderer-free logic + browser `data-testid` journeys.

## Why this matters

`ui/src` has nine jsdom component test files; two of them pin pure logic
through full React rendering for no React-specific reason. A renderer swap
deletes those files — and with them the only place two real invariants live:
the logo name fallback and the live-stream 200-cap/receipt-dedupe buffer.
Extracting the logic keeps the invariants at the layer that survives.

## Current state

**Item 1 — logo fallback**

- `ui/src/components/logo.tsx:43`: `const resolved = appName ?? configName ?? "everything.dev";`
- `ui/src/components/logo.test.tsx:24-41`: three tests render `<Logo />` via
  @testing-library with an `@/app` module mock to pin that ternary. No hook
  wiring or portal behavior is under test — the ADR 0050-stated React-specific
  reason is absent.

**Item 2 — live-stream buffer**

- `ui/src/routes/_authenticated/_dashboard/things/-live-stream.tsx:46`: inline
  reducer `[...previous, event].slice(0, 200)` plus receipt-id dedupe (newest
  200 rows kept; replayed payloads deduped by receipt id).
- `-live-stream.test.tsx:47-69`: two tests pin that logic through jsdom
  rendering + mock streams ("keeps replayed payloads as separate rows", "keeps
  the newest 200 received rows").
- `-live-stream.test.tsx:70, :98, :125`: genuinely React-specific (effect
  cleanup/abort-reconnect, DOM identity retention, StrictMode late-resolve) —
  these stay jsdom per ADR 0050.
- Browser-journey check (verified 2026-12-16):
  `tests/regression/browser/specs/api-client.spec.ts:17-29` runs two `/things`
  journeys ("things page renders plugin data from apiClient") — the Things
  surface is NOT journey-less, so extracting the buffer needs no compensating
  spec.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| ui suite | `pnpm --filter ui test` | all pass |
| Typecheck | `pnpm run typecheck` | exit 0 |

## Scope

**In scope**:
- `ui/src/lib/logo-name.ts` (create), `ui/src/lib/logo-name.test.ts` (create)
- `ui/src/components/logo.tsx` (consume the extracted helper)
- `ui/src/components/logo.test.tsx` (delete)
- `ui/src/routes/_authenticated/_dashboard/things/live-stream-buffer.ts` (create),
  `live-stream-buffer.test.ts` (create)
- `ui/src/routes/_authenticated/_dashboard/things/-live-stream.tsx` (consume)
- `ui/src/routes/_authenticated/_dashboard/things/-live-stream.test.tsx` (trim two tests, keep three)

**Out of scope**:
- Any other jsdom component test (stepper, composition-events-panel,
  router-error, -thing-details — all carry genuine React-specific reasons per
  the audit's cleared list).
- The regression api-client spec.
- Naming/placement conventions: new lib modules follow `ui/src/lib/` (kebab-case
  files); the buffer module colocates with its route because it is
  route-specific logic — match how `ui/src/lib/queries/*` vs route-local files
  are organized (if a route-local logic module convention exists, e.g.
  `-live-stream.ts`'s own dash-prefix pattern, follow it).

## Git workflow

- Branch: `advisor/122-renderer-free-extractions`
- Commit style: `refactor(ui): extract <logic> — ADR 0050 renderer-free pin`
- Do NOT push unless instructed.

## Steps

### Step 1: Extract the logo name fallback

Create `ui/src/lib/logo-name.ts`:

```ts
export function resolveLogoName(appName?: string, configName?: string): string {
  return appName ?? configName ?? "everything.dev";
}
```

Create `ui/src/lib/logo-name.test.ts` with the three cases the jsdom tests
pinned (app name wins; falls back to config name; falls back to the default) —
plain node vitest, no React imports, modeled structurally on
`ui/src/lib/queries/*.test.ts`.

In `ui/src/components/logo.tsx`, replace line 43's inline ternary with a call
to `resolveLogoName(appName, configName)`. Delete
`ui/src/components/logo.test.tsx`.

**Verify**: `pnpm --filter ui test` → all pass; `pnpm run typecheck` → exit 0.

### Step 2: Extract the live-stream buffer

Read `-live-stream.tsx` first and mirror the reducer's exact semantics
(verified excerpt at plan time: append new event, dedupe by receipt id against
existing rows, slice to newest 200). Create
`ui/src/routes/_authenticated/_dashboard/things/live-stream-buffer.ts` exporting
the pure operations (e.g. `appendEvent(rows, event)` → deduped, capped array;
`clearRows()` → empty), zero React imports. Rewrite the component to use it.

Create `live-stream-buffer.test.ts` with node tests for: replayed payload
becomes a separate row when the receipt id differs; same receipt id does not
duplicate; the 200 cap holds under flood (e.g. 250 events → 200, newest
retained); clear resets. These replace the two jsdom tests at `:47-69`.

In `-live-stream.test.tsx`: delete the two buffer-pinning tests, keep the three
React-specific ones (`:70`, `:98`, `:125` — abort/reconnect, DOM identity,
StrictMode), now asserting through the component's use of the extracted module.

**Verify**: `pnpm --filter ui test` → all pass, including the three remaining
jsdom tests; `pnpm run typecheck` → exit 0.

## Test plan

- `logo-name.test.ts`: 3 cases (listed above).
- `live-stream-buffer.test.ts`: dedupe-same-receipt, dedupe-differs, 200-cap
  flood, clear (listed above).
- No new browser spec needed — `api-client.spec.ts` already journeys /things.

## Done criteria

- [ ] `grep -rn 'testing-library' ui/src/components/logo.test.tsx` → no matches (file gone)
- [ ] `ui/src/lib/logo-name.test.ts` and the buffer node tests exist and pass
- [ ] `-live-stream.test.tsx` retains exactly its three React-specific tests
- [ ] `pnpm --filter ui test` exits 0; `pnpm run typecheck` exits 0
- [ ] No files outside the in-scope list modified
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- The live-stream reducer's real semantics differ from the plan-time excerpt
  (e.g. cap counts something other than rows, or dedupe keys on something other
  than receipt id) — mirror reality, but if the difference is structural,
  report instead of improvising.
- Extracting the buffer changes component behavior (any of the three remaining
  jsdom tests goes red) — report; StrictMode double-invoke interactions are the
  likely cause and need a maintainer's eye.
- `ui/src/lib/logo-name.ts`'s name collides with an existing module — rename
  follow the kebab-case convention and note it.

## Maintenance notes

- ADR 0050's direction is that more jsdom suites dissolve over time; the audit
  cleared the other seven as genuinely React-specific — do not extract them
  "while you're here".
- If the Things demo surface is ever replaced by a different scaffold entity,
  the buffer module moves with it — it is route-local by design.
