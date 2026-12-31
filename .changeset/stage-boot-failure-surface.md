---
"everything-dev": patch
---

Stage failures distinguish boot-failed from health-timeout: the Fly adapter observes the machine's state at health-timeout, and a machine that never reached `started` reports `boot-failed` with a `bos publish` / `flyctl logs` pointer (#1970, asks 1 and 3)

Completes the remaining asks of #1970 (the preflight ask landed in #1975): a stage deploy whose machine boot-crash-loops no longer reports as a generic health timeout. The Fly hosting adapter enriches `HealthTimeout` with the machine's observed state at timeout (a crash-looping machine never reaches `started`), the contract's failure-kind vocabulary gains `boot-failed` (ADR 0074's stage failure union, additive), and the handler classifies on it — the error names the boot state, points at `bos publish` for the most common cause (unpublished config), and names the exact `flyctl logs -a <app>` command for the boot output. `bootState: "started"` keeps the `health-timeout` classification — the machine is up, the probe is failing.
