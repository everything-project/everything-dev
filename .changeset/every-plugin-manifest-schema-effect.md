---
"every-plugin": minor
---

The ui manifest/compose contract schemas decode on Effect Schema behind the Standard Schema V1 bridge: `RouteRecordSchema`, `ComponentSurfaceSchema`, `PluginManifestSchema`, `ManifestSchema`, `ComposeRemoteSchema` and `ComposePayloadSchema` are now Standard Schema v1 values (Effect structs bridged via `Schema.toStandardSchemaV1`), so any Standard Schema consumer can validate them and the composed payload check maps to an Effect filter with identical failure messages. `parsePluginManifest` keeps its signature and throw-on-invalid behavior — the thrown type changes from ZodError to Effect's SchemaError. Exported type names and `["Type"]` shapes are unchanged; Effect's decoded arrays are readonly, so treat decoded manifest arrays as read-only.
