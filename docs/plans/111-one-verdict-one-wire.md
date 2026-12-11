# 111 — One verdict, one wire: the serving-plane sensors, reshaped

Written 2026-12-11 against commit the merged ADR 0073 PR (`main`). Implements
[ADR 0073](../adr/0073-one-verdict-one-wire.md) — the reshaped #1481/#1482,
completing plan [109](./109-slim-stack.md)'s **P1** (the actuator half, #1480,
landed as #1486). Closes the remaining two "serves broken silently" gaps.

## Legs

**L1 — the verdict service (the predicate, defined once).**

1. `ConvergenceVerdict` — tagged union: `healthy | digest-mismatch | watch-unhealthy | replacement-due | pointer-unreadable | client-events-degraded`. Pure function over named inputs (published pointer, served digest, watch `lastOutcome`, restart ledger, boot age, client-event counters); lives in `packages/everything-dev` (the predicate is pure; the I/O wiring is the host's — the ADR 0072 format/source split).
2. The host materializes the verdict on `/.well-known/version` (schema test pins the shape).
3. Unit tests: one fixture set per verdict arm, exercised through the one function.

**L2 — the wire (the write half of composition-events).**

1. `POST /composition-events` beside the existing SSE GET — same resource, same event schema (plan 098's), same-origin first-party, bounded payload.
2. **Dev sink** (plan 098 Part B): browser failures reach the `bos dev` session pipeline within seconds (`composition-events` → `services/dev/session.ts` sinks).
3. **Production sink**: bounded counters per bootId (fixed map, no growth), surfaced on `/.well-known/version` (`clientEvents: { … }`) and the runtime-map console (#1235).
4. **The emitter**: the hydrate bootstrap (`packages/everything-dev/src/ui/hydrate.tsx`, `remote.tsx` failure paths) already emits into the dev bus — add the production transport (`navigator.sendBeacon` on `pagehide`/`visibilitychange`; fire-and-forget, no retries).
5. **Self-governance, no flag** (ADR 0073 §3): sampling (first N per bootId per type, then rate-limited), verdict-aware caps (a degraded verdict raises the cap — incident mode — and the surface says so), field-allowlist schema test pinning the no-PII contract.
6. **Tests**: endpoint contract + sampling bound (unit); the emitter fires on #1465's signatures (extend the update-banner browser spec pattern); SSR pages never beacon (browser-only); the allowlist test.

**L3 — the consumers (thin by construction).**

1. `bos info <domain>` (landed, #1449) switches to the verdict service for its drift alarm: exit 0 healthy, exit 1 naming the arm (`digest-mismatch`, `watch-unhealthy`, `replacement-due`, `pointer-unreadable`, `client-events-degraded`) — the `bos upgrade --check` pattern.
2. `.github/workflows/convergence.yml`: 30-min cadence, runs `bos info` against the platform's own domains (staging if the endpoint exists); red run = the alert, verdict in the step summary; SHA-pinned actions, minimal permissions, no secrets (pointer read + `/.well-known/version` are public by design); repo-variable maintenance skip that names its reason in the summary.
3. Fleet sweep over the discovery index (#1284/#1289) is a non-gating follow-up.

**L4 — the idiom follow-up (separate ticket, #1507).**

Migrate `snapshot-watch` onto the pattern: `adoptBackoffMs` → `Schedule.exponential` (with the reset-on-clean semantics expressed in the schedule), `ReconcileTickDeps` → `Context.Service`, `ReconcileOutcome` → `Data.TaggedError`-family unions. Deliberately outside #1469's `services/deploy` scope; same rules (no behavior change, same surfaces).

## Gates

- `pnpm run typecheck`, `pnpm run lint`, `pnpm --filter host test`, the framework suites.
- The version-endpoint schema test and the beacon allowlist test are load-bearing — they pin the no-PII and no-content contracts.
- Browser regression: a hydrate failure surfaces in the counters and the console without a deploy (the #1465 repro class).
- Workflow conventions: SHA-pinned, minimal permissions, named skips.
- `bos mf check` green after each leg.

## Non-goals

- No persistence for client events (bounded in-memory counters only).
- No third-party telemetry, no retries, no client-side queueing.
- No flag on the sensor (ADR 0073 §3 — governance is mechanical).
- Fleet sweep and persistence are follow-ups, not gating.
