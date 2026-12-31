---
"everything-dev": minor
---

Alchemy `2.0.0-beta.88` and the Effect `4.2.3` family, with the `@distilled.cloud/*` rc.25 override that keeps fresh installs working ([#1831](https://github.com/everything-project/everything-dev/issues/1831) removes it when Alchemy pins a consistent distilled).

- The generated types module now compiles through `Codegen.Module` (Effect 4.2 removed `SchemaRepresentation.toCodeDocument`); the emitted declarations are equivalent, the import line and generated names differ cosmetically.
- The Fly hosting layer's error channel is honest: `flyHostingLayers` declares `ConfigError` instead of casting it away, and `api/src/lib/hosting-adapter.ts` propagates the widened type. Callers that load the adapter already wrap the load in `Effect.result`, so a missing Fly variable is a reported failure instead of a hidden one.
- `bos init`, `bos sync` and `bos upgrade` write the distilled override rows into every child workspace, and the scaffold catalog carries the pins, so children install cleanly under the Alchemy `beta.88` graph.
