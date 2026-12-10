---
"everything-dev": patch
---

the composition map's `RemotePath` literal union emits `never` when a runtime composes zero remote routes — the declared-composition policy's first zero-plugin runtime generated `export type RemotePath = ;` (invalid TS) and broke `bos typecheck`
