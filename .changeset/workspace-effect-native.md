---
"everything-dev": minor
---

refactor(everything-dev): the workspace subsystem's shared-deps, install, and linked-packages modules go Effect-native (issue #1471, subsystem 2 of 4). `syncResolvedSharedDeps`, `installWorkspace`, and `detectLocalPackages` return Effects whose `FileSystem`/`Path` requirements are closed internally with the shared `NodeIoLayer` — the validation failures travel the error channel (the original `Error` rejections preserved), and the promise world stays at each module's edge where the promise-world callers bridge with plain `Effect.runPromise`. Scoped carve-outs, documented in the PR: `workspace.ts` (the sync memoized walker), `build.ts`, and `catalog.ts` keep node APIs this PR — their sync-reader surfaces span scaffold/deploy/resolution, so they migrate with those subsystems' PRs.
