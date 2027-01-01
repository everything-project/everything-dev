# What comes back when it fails

Failure-mode triage for plugin development. Loaded from
[SKILL.md](../SKILL.md) when something breaks.

| word | do |
|---|---|
| pool dead / connection released right after startup | a transient scope — you extracted the driver instead of building the service via `buildScoped(...)` inside `initialize`; rebuild it that way (see [database](database.md)) |
| `ModuleFederationError` / `__webpack_modules__[e].call` in the browser | the deployed `mf-manifest.json` is older than the host's federation runtime — `bos check --leg composition`, then `bos plugin publish <key>`, restart the host |
| migration never runs | migrations execute inside `DatabaseLive`'s scoped layer at plugin boot — confirm the plugin booted and the `<YOU>_DATABASE_URL` secret resolves |
| handler can't see `context.userId` | the context zod schema is a filter — declare every field you use or the host's value is stripped |
| stale types in `plugins-client.gen.ts` | `bos check --leg manifest` (or `pnpm run typecheck`) after editing any contract |
