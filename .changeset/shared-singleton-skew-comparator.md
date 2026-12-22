---
"every-plugin": minor
---

New `every-plugin/shared-deps-spec` exports — the composition coherence comparator (`SingletonUse`, `SingletonSkew`, `CompositionVersions`, `compositionSkews`, `formatSkew`). The pairwise shared-singleton skew logic the host's boot guard and `bos mf check`'s UI gate both run is now defined once, over declared `{origin, versions}` pairs; both consumers migrated, all verdict strings unchanged.
