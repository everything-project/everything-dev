---
"everything-dev": minor
---

`bos info` now computes its verdict through the shared convergence predicate (ADR 0073) and exits nonzero on every drift arm: `digest-mismatch` (published vs served pointer — the #1465 state, previously undetected), `pointer-unreadable` (the registry cannot be read — the serving state cannot be verified), and `client-events-degraded` (client events report broken pages since boot). The result gains `pendingRestart` and `clientEvents`; adopt-failing and restart-pending keep their meanings. Scheduled-probe consumers get a red run on any drift arm.
