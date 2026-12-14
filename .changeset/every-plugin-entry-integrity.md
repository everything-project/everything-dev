---
"every-plugin": minor
---

`createPluginRuntime` registry entries pin a remote with `remote: { url, integrity }` — the loader fetches the entry and refuses to run it unless the bytes match the `integrity` SRI, with `IntegrityMismatch` as the cause. A bare-string `remote` loads unpinned, and can't half-specify a pin. Pinning a remote the process already runs under another pin, or unpinned, is refused too.
