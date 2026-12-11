---
"everything-dev": minor
---

Add the `everything-dev/convergence` subpath: `convergenceVerdict` — the one drift predicate over named inputs (ADR 0073), returning a tagged verdict (`pointer-unreadable | watch-unhealthy | replacement-due | digest-mismatch | client-events-degraded | healthy`) with cause-first precedence. The host's `/.well-known/version` now materializes a `verdict` field computed from the watch outcome, restart ledgers, and served digest; consumers that fetch the published pointer independently (`bos info`, the scheduled probe) pass it as an input and own the digest-mismatch arm.
