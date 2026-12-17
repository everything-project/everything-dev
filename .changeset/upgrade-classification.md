---
"everything-dev": minor
---

Upgrade classification (ADR 0079 decision 3): `classifyUpgrade(previous, next)` compares two platform release manifests per shared dependency — a served bundle tolerates the next release's singleton when it satisfies the previous pin's `requiredVersion` range — and returns the per-dep verdicts, the named offenders, the compat-floor check, and the overall `converge-only | rebuild-required` class. Pure over two manifests; consumers (the release train's rehearsal gate, the fleet console, the reconciler's cohort policy) recompute it, never store it.
