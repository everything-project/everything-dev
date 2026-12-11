# 0073 — One verdict, one wire: the serving plane tells the truth

Date: 2026-12-11
Status: Accepted (2026-12-11 — the #1481/#1482 reshape, maintainer-ratified in-thread)

Depends on: ADR 0036 (three pin planes), ADR 0037 (shared singletons), ADR 0043 (two-plane boot), ADR 0046 (verification spine), plan 098 (the composition-events bus), plan 109 (the slim stack — the sensor gaps), #1465 (the incident that motivated this), #1480 (the landed actuator), #1449 (`bos info`, landed).

## Context

Plan 109's audit found the serving plane open-loop: the publish plane has six gates, the serving plane had two passive surfaces. The Nov-29 incident (#1465) served a mixed generation for 11 days — SSR green, `/health` ready, client hydrate dead — found by a human, 263 commits late. Three tickets were filed: the actuator (#1480, landed as #1486), the convergence monitor (#1481), the client-error beacon (#1482).

As filed, the tickets undersell the machinery that already exists and grow a drift risk:

- The host **already runs the in-band loop Effect-shaped**: `snapshot-watch.ts` (30s fiber, hand-rolled exponential backoff, per-streak escalation) wired to `InstanceReplacement`, plus `snapshot-reconciler.ts` and `verifyPublishedPointer`. #1465's failure was not a missing loop — it was a verdict nobody consumed (`swap-failed` sat unread on a public endpoint).
- The **composition-events bus already exists**: `GET /composition-events` (SSE, replay + subscribe + heartbeat), host→browser, one-way; plan 098 Part B already wants the POST direction for dev.
- As filed, the drift predicate (pointer vs served digest vs watch state) would be computed **three times** — in the host, in `bos info`, in the workflow — the exact copy-and-drift failure that closed #1493.
- As filed, #1482 carried an env flag (`BOS_CLIENT_EVENTS=0`) to govern a sensor that already bounds itself mechanically.

Two fault classes also fix the architecture: **client-side breakage is invisible to the host by construction** (the #1465 symptom — the browser is the only witness, so a browser→host wire is necessary, not a smell), and **the host can be wrong about itself or dead** (it cannot see DNS→CDN→edge, and a broken host stops reporting) — which is the only reason an out-of-band check exists.

## Decision

**One verdict, one wire, one thin watchdog — all born Effect-native.**

1. **The verdict is a service, defined once.** `ConvergenceVerdict` — a tagged union (`healthy | digest-mismatch | watch-unhealthy | replacement-due | pointer-unreadable | client-events-degraded`) computed by one pure predicate over named inputs (published pointer, served digest, watch outcome, restart ledger, boot age, client-event counters). Same split as the registry key (ADR 0072): the pure predicate lives in `everything-dev`, the I/O wiring lives in the host. Three consumers, one definition: the version endpoint **materializes** it, `bos info` **exit-codes** it, the scheduled workflow just **runs `bos info`**.
2. **The composition-events resource gains its write half.** `POST /composition-events` on the existing resource — one event schema across planes (plan 098's), two directions: GET subscribes (consoles), POST contributes (browser testimony). `.well-known` stays read-only discovery/health. Dev sinks into the `bos dev` session pipeline (plan 098 Part B); production sinks into **bounded counters per bootId**, surfaced on `/.well-known/version` and the runtime-map console.
3. **The sensor is always-on and self-bounding — no flag.** Governance is mechanical: sampled per bootId per type, `sendBeacon` fire-and-forget (no retries, nothing queues client-side), a fixed-size counter map, and a field-allowlist schema test pinning "nothing user-identifying leaves the tab." The sampling cap is **verdict-aware**: healthy keeps caps tiny; a degraded verdict raises the cap (incident mode) and says so on the surface. A flag would only ever disable a sensor that already bounds itself — health surfaces don't get toggles (`/.well-known/version` has none).
4. **The watchdog stays external and thin.** A scheduled workflow (30-min) running `bos info` against the platform's own domains: red run = the alert, verdict in the step summary, repo-variable skip that names its reason. Its mandate is exactly the faults the framework cannot witness — a dead or self-blinded host, an outside view that differs from the inside view, client-visible breakage correlating through the counters.
5. **Born in the #1469 idiom.** `Context.Service` tags, tagged unions as values, `Effect.Schedule` for cadence. `snapshot-watch.ts` hand-rolls what Effect gives — `adoptBackoffMs` is `Schedule.exponential`, `ReconcileTickDeps` is a deps record begging to be a service, `ReconcileOutcome` is already a hand-written union; its migration is a follow-up ticket (#1507), deliberately out of #1469's `services/deploy` scope.

## Consequences

- The mismatch predicate cannot drift between host, CLI, and workflow — there is one.
- The version endpoint becomes the materialized verdict (schema test pins the shape); `bos info` becomes the single CLI truth command for a domain; the workflow invents nothing.
- The maintainer question in #1482 ("default-on vs opt-in") is resolved by construction: always-on, self-bounding, verdict-aware. There is no flag to argue about.
- Plan 098 Part B and #1482 share one route and one schema; landing either lands the route.
- The beacon's testimony is bounded evidence, not logging: counters name error *classes* and routes, never content.
- The serving plane's convergence loop gains its missing consumers: the verdict is read after deploys (adoption leg), between deploys (watch + verdict surface), and outside the host (workflow).
