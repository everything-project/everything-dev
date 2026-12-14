---
"every-plugin": minor
---

`createPluginRuntime` registry entries accept `entryIntegrity`, the SRI a remote's entry must match. A pinned entry that doesn't match is refused, with `IntegrityMismatch` as the cause. Pinning a remote the process already runs under another pin, or unpinned, is refused too; entries without a pin load as before.
