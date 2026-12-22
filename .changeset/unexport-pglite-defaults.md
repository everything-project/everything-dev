---
"everything-dev": patch
---

Unexport `PGLITE_DEFAULT_URL` and `PGLITE_TEST_DATABASE_URL` (#1684). The two exports lost their only justification when the legacy-database boot preflight was removed (#1679) — no external consumer imports either (verified by grep across the workspaces, tests, and templates), and the db surface's rule is that re-exports exist only for external consumers. Both consts stay module-internal; `pgliteDefaultUrlForSlug` and `resolveDatabaseUrl` remain the public URL surface.
