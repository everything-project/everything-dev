---
"every-plugin": minor
---

New `every-plugin/shared-deps-spec` exports — the composition coherence comparator (`OriginVersions`, `DeclaredVersion`, `VersionConflict`, `findVersionConflicts`, `describeConflict`). The version-conflict logic the host's boot guard, `bos mf check`'s UI gate, and the deploy train's composition gate all run is now defined once, over declared `{origin, versions}` pairs; all three consumers migrated, verdict strings unchanged. The ontology: origins **declare** the versions their builds embedded, the comparator finds **conflicts**, the guards **refuse** incoherent compositions, and the fix is **realigning** (`bos upgrade` / `bos deploy`). Internal-only helpers no longer exported: `toHostSharedEntry` (inlined into `buildMfCoreSharedDependencies`), `EFFECT_CRITICAL_SHARED_DEPS` (derived from `CORE_SHARED_DEPS` — use `isEffectCriticalSharedDep`).
