---
"everything-dev": minor
---

The platform manifest module ships as a public subpath — `everything-dev/platform/manifest` exports `classifyUpgrade`, `ManifestSchema`, and the `Manifest` type. The api shell's fleet console (ticket 03 of the managed-tier epic) classifies each managed stage's release delta from the manifests' own shared-dep ranges; consumers building upgrade machinery on the same data import the same classifier instead of re-deriving it.
