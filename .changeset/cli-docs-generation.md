---
"everything-dev": minor
---

The CLI's documentation is now a projection of its contract: `cliCommandMeta` entries carry `description` and `examples` (rendered by `bos --help` via Effect CLI and by `pnpm run docs:gen` into `docs/cli.md`, the in-skill catalog, and the `everything-dev#cli-reference` skill) — the notes sidecars are gone, so command prose has exactly one home. `docs:gen` still guards: it fails on stale generated docs, contract examples whose flags don't exist, prose tables that enumerate flags, and unregistered `BOS_*` reads (`services/env-registry.ts`, which also renders `.env.example`'s operator block and `docs/env-reference.md`). Child `llms.txt`/`skill.md` templates no longer advertise `/connect` or `/customize`.
