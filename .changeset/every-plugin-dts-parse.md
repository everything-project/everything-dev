---
"every-plugin": patch
---

Plugin rspack builds now parse declaration files that enter the module graph: the toolchain's own ts-loader push rides a second `builtin:swc-loader` rule for `.d.ts` without the node_modules exclude, so a deploy-shaped build (no persistent cache) whose graph resolves through a types condition no longer fails with `JavaScript parse error: Expected '{', got 'type'` on a dependency's `main.d.ts`. Workspaces that define their own ts rules keep their own semantics.
