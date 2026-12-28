# 113 — Schema artifacts: publishing, composing and pinning data types

Written 2026-12-14 against `9b05bfc7`. **TODO** — unblocked: #1440's types-registry decision is
[recorded](https://github.com/everything-project/everything-dev/issues/1440#issuecomment-7709281854),
D1–D4 below, settling what [ADR 0072](../adr/0072-building-blocks-three-packages.md) held open. This is the framework half of
**candidate (b), types as first-class registry documents**, which
everything-market settled on
([57995045](https://github.com/everything-project/everything-market/commit/57995045fe02a869644e38cda5fc425367cb62db);
[white paper §5](https://github.com/everything-project/everything-market/blob/main/WHITEPAPER.md#5-the-types-registry-full-type-safety-and-convergence)):
a shared type outlives any one plugin's release, and importing it must never pull in
code.

## The target

A **schema artifact** is a pure data document: no code, a closed schema, an ID
`<gateway>/<name>@<major>` naming the composition that publishes it (D2), immutable
once published, with its own minors. A composition **declares** the types it uses,
declarations **layer through `extends`**, and `bos` **pins** them in `bos.lock.json`
and **compiles** them at build time into TypeScript, Effect Schema validators and a
derived JSON Schema.

A type in D1's source format, and the config line that uses it:

```ts
export const Profile = Schema.Struct({
  name: Schema.String,
  bio: Schema.optionalKey(Schema.String),
  role: Schema.Literals(["member", "maintainer"]),
  links: Schema.Array(Link), // Link is annotated `everything.dev/link@1`
}).annotate({ identifier: "everything.dev/profile@1" });
```

```json
"types": { "everything.dev/profile@1": {} }
```

Each type is stored as its own record, with `Link` left as a `Reference` to its ID,
not copied in. Types generation (the refresh leg — `bos check --leg manifest`, install,
dev, build; the `types gen` command retired per plan 125) reassembles the pinned records
and emits a `Profile` type and validator; `link` resolves through its own pin. Homes follow #1440's
mapping and [ADR 0072](../adr/0072-building-blocks-three-packages.md) §5's format/source split:

| concern | home | until `every-remote` exists |
|---|---|---|
| document format, closed-subset and additive checks, ID parsing | `every-remote` | `everything-dev` |
| resolution (the FastKV read), publish verification, search | `everything-dev` | `everything-dev` |
| validation at write | the using plugin's runtime (generated validators) | same |

## Decisions

- **D1 — source format.** Authors write Effect Schema, and the record
  is its stored representation (`effect/SchemaRepresentation`, marked stable),
  restricted to a closed subset: no `Unknown`, `Any`, `Declaration`, index
  signature or check. Both checks walk that representation, and Effect already
  derives all three outputs from it. The cost: Effect owns the format. It's stable
  within 4.x, but a later major may change it, so each record names the Effect major
  that wrote it. Not chosen: a closed JSON IR of our own, or a closed JSON Schema
  subset.
- **D2 — who owns a type ID.** The composition that publishes it,
  written `<gateway>/<name>@<major>` as the white paper does
  (`everything.market/used-guitar@1`). A gateway doesn't name a signer
  (`nearbuilders.org` has three claimants; [ADR 0001](../adr/0001-fastkv-registry-namespace-signer.md)), so pins carry the account: the
  declaring composition's gateway maps to its own account, an `extends` gateway to
  the account its `bos://` ref names, and any other type is written in full,
  `<account>/<gateway>/<name>@<major>`. Not chosen: account-owned
  `<account>/<name>@<major>`.
- **D3 — key layout.** A top-level `types/` family beside `index/`
  ([ADR 0066](../adr/0066-registry-discovery-index.md)'s reasoning: listing the prefix returns only types), with [ADR 0040](../adr/0040-registry-wire-cutover.md)'s tag
  over immutable records: `types/<account>/<gateway>/<name>/<major>.<minor>.json`
  and a `<major>.json` tag naming the latest minor and its digest.
- **D4 — adoption signal for search.** Counted from published configs, with no new
  wire surface (slower). "Which compositions declare type T" is
  [#1501](https://github.com/everything-project/everything-dev/issues/1501)'s query
  asked of types and shares its route; if #1501 later adds a capabilities field to
  `index/`, types join that amendment. Ranking by adoption is this plan's choice, since
  #1501 leaves ranking out.

## Legs

L1–L3 are the usable slice: a composition compiles its own and its inherited types.

**L1 — the document and its checks (pure).**

1. The record schema (D1: the representation, its Effect major, the type ID), ID
   parser and content hash (SRI, as the verify engine computes it).
2. **Closed-subset check** over the representation: no `Unknown`, `Any`,
   `Declaration`, index signature or check; every `Reference` names a type ID.
   Effect fails closed here too: a check revived without its reviver throws.
3. **Additive check** between two minors of one major: only new optional fields
   pass; removal, rename, retype, or a literal union gaining or losing a member fails
   and names the field. Generated validators drop undeclared fields (Effect Schema's
   default), so an `@1.0` reader takes an `@1.3` payload.

**L2 — publish and resolve.**

1. `bos types publish <file>` runs the closed-subset check, and the additive check
   against the latest minor, then writes the record and moves the tag in one batch
   (D3).
2. Resolution `<gateway>/<name>@<major>` → account (D2) → tag → record, verified
   against the tag's digest, returning `{ minor, integrity, blockHeight }` so a pin
   names the exact write (`key@blockHeight`, per the [#1444
   decision](https://github.com/everything-project/everything-dev/pull/1444#issuecomment-7633065881)).
3. **Enforced at read.** FastKV accepts any write from the signer, so resolution
   re-runs the additive check against the caller's pinned minor (or the previous one
   without a pin) and refuses a record that fails it, as the [ADR 0046](../adr/0046-verification-spine.md) spine does.

**L3 — declare, layer, pin, compile.**

1. `types` becomes a top-level `BosConfigSchema` field (and a `BOS_CONFIG_ORDER`
   entry, on the Effect Schema #1475 landed), keyed by type ID so declarations layer
   per key down `extends` and leave room for per-type options. A child omits an
   inherited type with `null` ([ADR 0057](../adr/0057-plugin-composition-policy.md) rule 2); chain order never resurrects it.
   defu skips `null`, so `merge.ts` handles `types` explicitly, as it does `plugins`
   and `app.auth`. Unlike `plugins`, types inherit: they're vocabulary.
2. The lockfile gains `types: { [id]: { account, minor, integrity, blockHeight } }`
   beside `contracts`, outside `pointerDigest` (the bundles that compiled the types
   are pinned in `remotes`). A config without `types` resolves to the same bytes and
   digests as before, as [ADR 0075](../adr/0075-validate-only-walk.md) requires.
   `bos lock` carries pins forward and resolves only new IDs; `bos lock --check`
   fails when declared and pinned sets differ. A minor bump is an explicit
   `bos upgrade` step.
3. Types generation reads the pinned set through the pin, as plugin contracts are
   (#1505), and writes `.bos/generated/types/` with Effect's own compilers:
   `fromRepresentation` for validators, `toCodeDocument` for TypeScript, and
   `toJsonSchemaDocument` for non-TypeScript readers, plus one discriminated union
   over composed IDs. The derived JSON Schema allows extra properties on purpose, so
   an older reader takes a newer minor's payload; the closed subset governs the
   source, not this read-only output.
4. **A composition's own terms:** `{ "source": "types/<name>.ts" }` on a
   declaration under its own gateway compiles the local file under the L1 checks, so
   a term is usable before it's published. `bos lock --check` fails until
   `bos types publish` pins it; once pinned, the pin wins. Whether a unit's
   `bos.app.ts` declares its own types follows #348.

**L4 — readers of types they didn't compose.** A type may declare a base
(`extends: "<gateway>/<root>@1"`). Every compiled type carries its type ID and base
ID as data, the union's discriminant. The generated decoder returns
`{ _tag: "known" }` for a composed type and, for an uncomposed one, decodes the base
it does compose (`{ _tag: "base" }`), never an untyped bag. An aggregator reading
through the typed client ([#1498](https://github.com/everything-project/everything-dev/issues/1498))
is the first caller: #1498 types the call, this types the items it returns.

**L5 — later.** Once a second publisher exists: `bos types search`, ranked by
adoption (D4) with canonical prefixes first, and `supersededBy` on a record, which
types generation warns about and `bos upgrade` offers to migrate. Canonical is
per composition, not registry-wide: a composition declares the prefixes it treats
as canonical in a prefix-keyed map beside `types`, layered down `extends` the same
way (a child drops an inherited prefix with `null`), and search ranks the prefixes
of the composition running it first. A prefix resolves to an account by
D2's rule in the composition that declares it, so a gateway's other claimants
never rank as canonical, however far down `extends` it's inherited.
everything.market declares `everything.market/`, so every store extending it
converges on the same canonical types; another ecosystem declares its own, and no
steward picks for everyone.

## Non-goals

- Any concrete type or catalog.
- Runtime type description or reflection.
- Changing how plugin oRPC contracts are typed ([ADR 0060](../adr/0060-standard-schema-contracts.md)): artifacts are data,
  contracts are code.

## Gates

- `pnpm run typecheck`, `pnpm run lint`, `pnpm run test:framework` green per leg.
- L1: every closed-subset and additive rule has a passing and a failing fixture.
- L2: a forged record, a moved tag, a non-additive minor (including one the caller's
  pin skipped), and a short ID whose gateway maps to more than one account are each
  refused at resolution.
- L3: types generation is idempotent (the init matrix's `born-green:types-idempotent`
  gate) and emits no `unknown` or `any`; a child's `null` omits one inherited type
  and a grandchild doesn't bring it back; an `@x.0` payload decodes under the `@x.1`
  validator and the reverse; a local type compiles before publishing and
  `bos lock --check` fails until it's pinned.
- L4: a reader composing only the base decodes a derived payload as the base.
