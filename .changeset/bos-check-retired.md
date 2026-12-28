---
"everything-dev": minor
---

`bos check` retires — the command-topology consolidation of ADR 0084: its pure gates (release-manifest compat, route-tree parity, federated-remotes compat) live as composition checkers, and the spawn loop's gate leg is `bos verify`, which walks the integrity chain plus every composition requirement at the audit ceiling and renders the verdict (`--json` emits `CompositionVerdict`). `bos mf check` stays as the load-ceiling view. Install remains an action: `bos install` (the spawn loop's `bos init` / `bos plugin add` legs already run it).
