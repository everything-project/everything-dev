---
"everything-dev": minor
---

`bos verify` walks the composition requirements (ADR 0084) — after the integrity chain walk it runs the registered checkers (release-manifest compat, route-tree parity, federated-remotes compat at their planes, plus declared-version coherence when a session runtime is built) and renders the composition verdict alongside the per-pin results; `--json` includes it. New `services/composition/checkers.ts` — the gate wrappers behind the `RequirementCheck` record; a gate that cannot run (no manifest, unreachable host, missing map) is `skipped`, never a violation. Contract: `VerifyResult` gains the additive optional `composition` section.
