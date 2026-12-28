---
"everything-dev": patch
---

fix(everything-dev): the ui-facade declaration emit anchors its generated tsconfig at the project root instead of `process.cwd()` (issue #1837). `emitSourceDeclarations` built `PROVIDER_GEN_DIR` (`.bos/ui-types`) relative to the invoking shell's cwd, so `bos init <domain> --directory <name>` — which runs the emit in-process with the cwd still at the parent — wrote its generated tsconfig outside the child and resolved the ui tsconfig's `types: ["node"]` against a directory chain with no `node_modules`, degrading the leg to `error TS2688: Cannot find type definition file for 'node'` (the child's ui declarations never materialized; the child itself was never missing `@types/node`). The gen dir, the ui source roots, and the consumer workspace roots now resolve against the project root: the leg succeeds for any cwd, and `bos init` no longer drops a stray `.bos/` into the invocation directory.
