---
"every-plugin": minor
---

New `every-plugin/shared-deps-spec` exports — the composition skew comparator (`SingletonSkewUse`, `SingletonSkew`, `divergedSingletonUse`, `allSingletonSkews`, `firstSingletonSkew`, `formatSingletonSkewUses`). The pairwise shared-singleton skew logic the host's boot guard and `bos mf check`'s UI gate both run is now defined once; both consumers migrated, all verdict strings unchanged.
