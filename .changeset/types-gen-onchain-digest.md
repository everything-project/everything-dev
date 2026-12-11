---
"everything-dev": patch
---

`bos types gen` verifies remote plugin contract types against the on-chain digest. When a plugin's pin covers its `plugin.manifest.json`, the manifest and its `contract.d.ts` are read from the pinned version directory and each must match the integrity the version manifest records; a mismatch, or types the pin doesn't cover, fails that plugin instead of falling back to the CDN's own `sha256`. Plugins without a digest keep the previous behaviour.
