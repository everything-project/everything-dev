---
"everything-dev": minor
---

The retired legacy-database boot repair is removed (issue #1474, one PR per legacy family). The one-time preflight that ran at every CLI boot no longer rewrites compose-era `postgres://everythingdev:…@localhost:543x/…` URLs in `.env`, no longer splits `.env` pins sharing the pre-ADR-0044 shared PGlite dir (`pglite:.bos/db`) into per-identity subdirs, and no longer relocates a scaffold-shaped `docker-compose.yml` to `.bos/compose-retired/` — ADR 0038 retired the compose setup and ADR 0044 the shared-dir topology, and the migration window is closed. Setups still carrying those pins fail loud at `bos dev` preflight with remediation guidance instead of being auto-repaired; operator-owned `postgres://` URLs and production databases are unaffected.
