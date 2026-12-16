---
"everything-dev": patch
---

Spawn-loop speed (#1457, #1450): the release template tarball is now cached ref-keyed at `~/.cache/everything-dev/templates/<ref>.tar.gz` — release refs are immutable, so a warm `bos init` performs zero tarball downloads, a corrupt entry is discarded and re-downloaded, and the mutable main/master fallback path stays uncached; the cached sidecar carries the resolved commit sha so provenance survives a cache hit. Contract-source resolution in types gen runs concurrently — api and auth resolve in one wave and the composition map fetches every remote manifest and backend plugin-manifest asset in parallel waves — cutting the advanced scaffold's serial HTTP round-trips (~15s) to roughly the longest single fetch. Source and status ordering, per-source failure degradation, and output bytes are unchanged.
