---
"everything-dev": minor
---

feat: plan 113's composed types. `bos types publish <file>` publishes the type IDs a schema module declares (annotate exports with `identifier`) as immutable per-minor records under a per-major tag, refusing anything outside the closed subset or a change that is not additive over the published minor; resolution verifies records against their tag and history at read time. Compositions declare the types they use in a top-level `types` map, layered down `extends` (a child's `null` omits an inherited one). `bos.lock.json` gains a `types` pin per declared ID (account, minor, integrity, block height), outside the pointer digest, checked by `bos lock --check`. `bos types gen` compiles declared types through their pins — or from a local `{ source }` file until published — into `.bos/generated/types/` (an Effect validator and TypeScript type per ID, a `Types` map, a `Composed` union, and a JSON Schema).
