---
"every-plugin": minor
---

New `every-plugin/shared-deps-spec` exports — the composition coherence comparator (`OriginVersions`, `DeclaredVersion`, `VersionConflict`, `findVersionConflicts`, `describeConflict`). The version-conflict logic the host's boot guard and `bos mf check`'s UI gate both run is now defined once, over declared `{origin, versions}` pairs; both consumers migrated, all verdict strings unchanged. The ontology: origins **declare** the versions their builds embedded, the comparator finds **conflicts**, the guards **refuse** incoherent compositions, and the fix is **realigning** (`bos upgrade` / `bos deploy`).
