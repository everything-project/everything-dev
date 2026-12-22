---
"every-plugin": patch
---

`ensureGeneratedRspackConfig` takes `{ quiet: true }` to generate the synthesized rspack config without printing the "rspack.config.js not found" notice. A caller that generates configs for many workspaces at once owns its own reporting; the default is unchanged for the `every-plugin` CLI, and `bos dev` now passes `quiet`, so a session no longer prints that notice once per static slot.
