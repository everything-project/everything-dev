---
"everything-dev": minor
---

`ClientRuntimeConfigSchema` decodes on Effect (#1524 item 4): `Schema.TemplateLiteral` for the root-prefixed `rpcBase`, the compose payload embeds every-plugin's bridged `ComposePayloadSchema` directly as a struct field, and `variables` maps to the existing `JsonPairSchema` Effect twin. The zod leaves leave `types.ts` with this change — `JsonObjectSchema` and `SharedDepMapSchema` are deleted (their Effect twins `JsonPairSchema` / `SharedDepPairSchema` were already the consumed surface), `SharedConfig` derives from the Effect shared-dep struct, and the hand-written `JsonObject`/`JsonValue` interfaces stay as the mutable projections of the decoded shape. `ClientRuntimeConfig` is the `DeepMutable` projection of the decoded type, so consumers are unchanged. This closes the last zod leaf in the config-surface chain: `types.ts` imports neither zod nor a zod view.
