---
"every-plugin": patch
---

A bare remote URL now tries the bundle's `mf-manifest.json` first, then `remoteEntry.js` beside it. Before, it tried only `remoteEntry.js`, which published bundles don't serve because their entries are hashed. If neither loads, one error names both URLs and why each failed, and keeps both causes. A URL whose path names a file is used as given, query string included; before, a cache-busted `remoteEntry.js?v=…` had `/remoteEntry.js` appended inside its query.
