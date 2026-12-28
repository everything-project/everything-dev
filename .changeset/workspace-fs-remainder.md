---
"everything-dev": minor
---

refactor(everything-dev): the workspace subsystem's async file I/O rides the platform FileSystem/Path services (issue #1471, subsystem 2 remainder). The hash walkers, the dist-integrity checks, the content-hash oracle's cache I/O, and the typecheck/install preflight surfaces convert to Effects closed with the shared `NodeIoLayer` — exported signatures unchanged (promise adapters at the edges), `contentHashStalenessOracle` gains an optional `io` layer for in-memory `FileSystem` injection in tests, and `installPreflightErrors`/`selectTypecheckWorkspaces` expose the R channel for layered tests. Documented carve-outs: the sync discovery/input-manifest core (`findWorkspaceRoot`, `workspaceDirOf`, `localDepsOf`, the tsconfig chain, `distOracle`) and `catalog.ts` keep node's sync APIs — their sync contracts span scaffold/deploy/resolution and the handlers.
