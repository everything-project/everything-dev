---
"everything-dev": patch
---

Drop the legacy shared-journal migration adoption (#1474). `runMigrations` no longer copies known rows out of the pre-release shared journal (`drizzle.__drizzle_migrations`) into per-workspace journals on first boot: v2 has no v1 upgrade path to carry, nothing in the wild migrates across the boundary, and the mechanism had no test coverage. Per-workspace journals (`drizzle.__drizzle_migrations_<slug>`) and the ahead-of-build guard are unchanged.
