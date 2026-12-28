---
"everything-dev": patch
---

`bos build` writes `bos.manifest.json` — the app-level manifest (plan 125, #1892): one generated artifact describing what the checkout builds and composes (composition slots, authored-vs-inherited domain verdict, built targets, toolchain versions). Authored config stays authored; bos.lock.json stays the frozen composition; the manifest is the built/runtime-side view the consolidated check (#1893) will read.
