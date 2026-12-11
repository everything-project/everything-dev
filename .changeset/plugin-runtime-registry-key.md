---
"every-plugin": minor
---

A plugin registry entry's `remote` can be a plugin's registry key, `<namespace>/<account>/<gateway>/plugins/<id>`. The runtime reads the app's published config from FastKV (testnet for `.testnet` accounts), follows `extends`, checks the version manifest against the on-chain digest, and loads the pinned version's entry. The registry key model (`keyPathOf`, `parseCompositionRef`, and the new `parseRegistryKey` for the text form) is now exported as `every-plugin/registry/keys`, and the FastKV network and URL helpers (`networkIdForAccount`, `registryBaseUrlForNetwork`, `fastKvUrl`) as `every-plugin/registry/fastkv`.
