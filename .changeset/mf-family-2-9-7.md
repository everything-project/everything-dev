---
"every-plugin": patch
"everything-dev": patch
---

The `@module-federation/*` family moves to the current patch line — runtime/enhanced/sdk/runtime-core/dts-plugin/rsbuild-plugin/runtime-tools 2.9.5 → 2.9.7 and `@module-federation/node` 2.7.55 → 2.7.57 (issue #1060's upgrade plan). Behavior notes verified for this platform: #5006's rejected-entry-promise eviction has been in since 2.9.1 (the `purgeRemoteEntryCache` scrub is expected dead — verified by repro before deletion in plan 124), and `registerRemotes(…, { force: true })` performs the same global-slot cleanup the private `removeRemote` mirrors delegate to, so the node-plane refactor adopts the public path. The node plugin's `fetchAndRun` chunk loader (compiled into every container) still honors the declared `fetch` hook — the integrity-in-pipeline contract plan 124 builds on is unchanged across the bump.
