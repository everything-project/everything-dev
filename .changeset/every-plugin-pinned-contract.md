---
"every-plugin": minor
---

Add `every-plugin/pinned-contract`: `loadPinnedContract({ base, version })` reads a plugin's `plugin.manifest.json` and the contract types it names through a version manifest's pin, checking each against its pinned SRI. Either file missing from the pin, or a mismatch, fails with a tagged `PinnedContractError`; nothing is read from the mutable slot root.
