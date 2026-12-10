# 109 — The slim stack: the map, the feedback loops, the delta

Written 2026-12-10 against commit `6944deec`. The current-state graph as it runs
in production, the sensors watching each seam, and the delta to the slim target.
Born from the rc.46 incident (#1465 — a mixed generation served for 11 days
inside the deploy→serve seam) and plan [108](./108-byo-agent.md)'s
bring-your-own-agent arc.

## The map

```
1 AUTHORING          2 PUBLISH                3 SERVING                       4 CONSUMPTION
─────────────        ───────────────          ──────────────────────          ───────────────
agent harness   ─┐   the train          ─┐   universal image (host)    ─┐   open tab
platform surface │→  preflight → build  │   pointer watch → swap      │→  visitors
bos.app.ts+lock  │   → upload → publish │   compose plane ★           │   agents
workspaces (units)│   → hosting legs    │   boot-frozen backends       │   child CI
                 ─┘   bundle CDN         │   serving surfaces     ──────┘
                      FastKV registry    │        ↑
                      Railway / Fly  ────┘   two artifacts cross the seam:
                                             the pointer and the bundles —
                                             they move independently ★
```

★ marks the seams that produced the incident: the pointer and the CDN bundles
can drift apart (mixed generation), and the compose plane — server session +
client payload + digest parity — is where a drift becomes user-visible.

Two structural observations:

1. **The architecture is sound; the runtime half is open-loop.** ADR 0043's
   two-plane split is right. But the serving plane's convergence loop has no
   sensor between deploys and no actuator when it stalls — the publish plane
   now has six gates, the serving plane has two passive surfaces
   (`/.well-known/version`, the refresh banner).
2. **One looseness generates the machinery downstream.** The pointer/bundle
   independence is what SRI pins, digest parity, the adoption leg, and the
   compose invariant all compensate for. The slim version keeps the guards and
   shrinks the guarded surface (the compose duality — #1438 `lazyRemote`,
   #1440 `every-remote`).

## The feedback sensors

| Sensor | Watches | State |
|---|---|---|
| Smoke gate | image × config, SSR HTML, OpenAPI, mf check (+ hydration leg) | LIVE + PR #1477 |
| Promote probe | rotation (fresh bootId + pointerDigest); unhealthy watch rejects | LIVE, strengthened in PR #1478 |
| Adoption leg | every deploy polls the pointer + watch until converged | PR #1478 |
| Watch escalation | itself — one error per stuck streak + failure fields on the version endpoint | PR #1478 |
| Post-train invariant | registry surfaces on release legs | LIVE |
| Compose invariant | the client payload carries every facade-declared remote | PR #1468 |
| Refresh banner | open, visible, signed-in tabs (~90 s worst case) | LIVE |
| Browser error bus | hydration errors → `bos dev` | LIVE, **dev only** |
| `bos verify` · `mf check` · `lock --check` | served bytes, singleton skew, composition drift | LIVE |
| Runtime-map console | composition inventory, mounts, declined claims | LIVE |
| **Client-error telemetry** | **nothing — a real user's broken hydrate dies in their console** | **GAP → #1482** |
| **Convergence monitor** | **nothing between deploys — a stuck watch is visible only if someone polls** | **GAP → #1481** |
| **Restart actuator** | **reconciler + instance replacement exist, default-off, held-only — swap-failed never acts** | **GAP → #1480** |
| **Time-to-URL measurement** | the onboarding loop itself | **GAP → #1441 (manual-first run owed)** |

## The incident trace — how Nov-29 slipped every seam

1. Merge → train green: publish + CDN bundles update; the host's adopt fails
   deterministically (compose-class error) → `swap-failed`.
2. The watch logs to itself: retries forever at the 5-min cap; `/health` stays
   `ready`; nothing consumed `lastOutcome`.
3. The probe is skipped: the idempotent "already up to date" path carried no
   `pointerDigest` → no verification, reports green.
4. A red probe ≠ rollback: probe failures leave the config published — new
   bundles, old host persist across trains.
5. The invariant is blind: release legs only, registry surfaces only.
6. Eleven days mixed: SSR keeps rendering (the compose session) → the smoke
   stays green; hydrate breaks client-side.
7. A human finds it, 263 commits late.

## The slim target

One authored file (`bos.app.ts`) · one committed artifact (`bos.lock.json`) ·
five commands (#1441) · one registry (FastKV) · one image · one substrate seam
(HostingAdapter, ADR 0035 — Railway and Fly as adapters, stages the default
tier) · one gate report (the deploy legs collapse into one deploy-truth
document) · one agent surface (`/skill.md` + MCP). And the defining metric:
**zero failure modes that can serve broken silently.**

### The delta

**DELETE**

- The in-repo agent loop — harnesses own it (#1437; the MCP surface is proven,
  #1310).
- 45+ CLI commands → the five-command front door (#1441).
- The legacy config form (`bos.config.json` beside `bos.app.ts` — open
  question in target-state; retire).
- Dead verify overlap — the six gate names collapse into one gate report.

**CONSOLIDATE**

- Three packages, one duty each — every-remote · every-plugin · everything-dev
  (#1440).
- One substrate seam — HostingAdapter (ADR 0035, Proposed) with Railway + Fly
  adapters; the stage plane becomes the default "get a link" tier (plan 108).
- The compose machinery — #1438 (`lazyRemote`, `ssrRemoteEntry`) and the
  every-remote split shrink the SSR/hydrate parity surface ★.
- Boot cost — static slots + plans 105–107 on the 31 s cold host (#1105
  phase 3).

**TURN ON**

- The restart actuator — instance replacement on terminal swap-failure
  (#1480); conversion of the 11-day silent incident into a bounded loud one.
- Client-error telemetry — prod hydrate errors → the composition-events wire →
  the runtime-map console (#1482).
- The convergence monitor — a scheduled pointer/watch probe between deploys
  (#1481, on #1447's `bos info`).
- User-funded leases — the platform subsidy lifts into custody-funded (#1464,
  #1252).

### The metrics

| Metric | Baseline | Owner |
|---|---|---|
| time-to-URL | unmeasured — the spawn-loop run is owed (#1441, manual-first) | plan 108 phase 2 |
| cold host boot | 31.2 s (plan 104) | plans 105–107 |
| silent-failure modes | 3 known gaps (#1480/#1481/#1482) | plan 109 P1 |

## Legs

**P0 — restore trust (in flight).** PRs [#1468](https://github.com/everything-project/everything-dev/pull/1468)
(compose invariant), [#1477](https://github.com/everything-project/everything-dev/pull/1477)
(hydration smoke), [#1478](https://github.com/everything-project/everything-dev/pull/1478)
(adoption verification) → the operator redeploys production → #1465's recovery
leg closes for real.

**P1 — the three sensors + the subtraction (this plan's executor legs).**

- #1480 — instance replacement on terminal swap-failure (the actuator).
- #1482 — the production client-error beacon (the sensor).
- #1481 — the convergence monitor (the monitor; builds on #1447).
- #1437 — remove the agent loop (ready-for-agent, unchanged).

**P2 — structural slimming.** Gate consolidation (one deploy report), #1440,
#1438, plans 105–107, #1441 front door + the measurement run.

**P3 — economy + tenancy.** The subsidy lifts (#1464, #1252); tenancy behind
the HostingAdapter (ADR 0035 → the Fly adapter; the Railway leg becomes an
adapter call).

## Why this stays honest

Review lens (inherited from the 093–100 campaign and plan 108): tooling never
quietly skips, silently drops, or lies. The three P1 tickets are exactly the
missing "never silently" for the serving plane — the publish plane got its
guards in P0; the serving plane gets its sensors, monitor, and actuator in P1.
