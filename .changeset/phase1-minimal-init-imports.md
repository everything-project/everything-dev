---
"everything-dev": patch
---

Phase 1 of the loop plan (plan 125): `bos init` is minimal — a delta-only authored descriptor (name, extends, release, seed; identity deferred to `bos login` and deploy), zero prompts, and the old overrides/level/compose/source/flags are gone. `bos imports add` becomes the one extension verb — variadic workspaces defaulting to ui and api, each copied from upstream and **claimed** in the authored config (slot stamp, workspace glob, root scaffold only-if-absent, root scripts), one install for the whole run. Deleted: the full-copy scaffold path (starter canvas, brand strip, route exclusions, prune, init snapshot, starter-lock matrix), `--overrides/--plugins/--compose/--level/--account/--domain/--source` flags, and `bos registry use`'s init-only cousin paths. Front door: init → imports → dev → verify → deploy.
