---
"every-plugin": patch
---

Plugin build externals now extend the defaults instead of replacing them. A `build.config.ts` that declares its own `externals` no longer silently drops `pg` and `@electric-sql/pglite` — bundling those pulls pglite's wasm/data binaries into the rspack pipeline and fails the build (the deployments plugin hit this through the shared everything-dev/db fallback after ADR 0070). The runtime resolves both from real node_modules; overrides only ever add.
