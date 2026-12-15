---
"everything-dev": minor
---

The verdict tells the truth (ADR 0074): an unchanged-pointer integrity failure surfaces as `watch.lastOutcome: "integrity-failed"` (a watch-unhealthy verdict, unhealthy for the promote probe) instead of `clean`; `/.well-known/version` carries the host's own health summary (`health: { api, auth, ssr, pluginFailures, pluginWarnings }`) and a degraded host reads `host-degraded`; `bos info` exits nonzero for `restart-pending` and `host-degraded` — satisfying plan 111 L3.1's exit-code contract (the convergence watchdog goes red on a fleet sitting in stale-serving or on a degraded host).
