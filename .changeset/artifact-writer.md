---
"everything-dev": patch
---

Generated artifacts write through one path (#1459): `writeArtifactIfChanged` (mkdir + read-compare-write, ENOENT-tolerant) replaces the two divergent `write*IfChanged` implementations, the inline changed-check in the composed route tree, and — most importantly — the composition map's unconditional writes. `composition-map.gen.ts` and the map JSON stop rewriting bytes on no-change runs, which was invalidating the ui watch on every regen. The two ui-target loops in the artifact pass dedupe into one.
