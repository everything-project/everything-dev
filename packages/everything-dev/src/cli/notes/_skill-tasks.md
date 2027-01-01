## The tasks you will actually be given

**"Regenerate the types."** `bos types gen` — or `pnpm run typecheck` (regenerates first). Never hand-edit `*.gen.ts` files.

**"Which command deploys?"** `pnpm run deploy` (the full train, tiered by the authored config). Config-only republish is `bos publish`; one plugin is `bos plugin publish <key>`.

**"What release am I on?"** `bos manifest` — the resolved release manifest and its source; `--check` adds the compat gate. `bos upgrade --check` is the manual drift alarm against the latest release.

**"What is running right now?"** `bos ps` (processes), `bos status` (health/versions), `.bos/logs/dev-latest.log` (logs).

**"Something is red."** `bos doctor` — session, slots, serving verdict, recent errors. `bos compose status` targets the live session first.
