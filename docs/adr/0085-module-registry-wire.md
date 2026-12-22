# 0085 — The module registry wire: the key family, the record, and the install contract

Date: 2026-12-21

Status: Proposed (plan [126](../plans/126-module-registry.md)'s phase 1; review artifact on PR #1824, stacked on [#1536](https://github.com/everything-project/everything-dev/pull/1526))

Numbering note: [ADR 0084](./0084-plugin-contract-v-next.md) renumbered from 0078 when this branch merged main; this ADR takes 0085.

Depends on: [ADR 0001](./0001-fastkv-registry-namespace-signer.md) (namespace=signer), [ADR 0040](./0040-registry-wire-cutover.md) (typed keys, thin tag + immutable records), [ADR 0046](./0046-verification-spine.md) (the integrity spine), [ADR 0066](./0066-registry-discovery-index.md) (the index family), [ADR 0072](./0072-building-blocks-three-packages.md) (the key-split rule: parser → every-remote, fetcher → everything-dev), [ADR 0084](./0084-plugin-contract-v-next.md) (the unit shape this wire publishes).

## Context

Plan 126 builds the module registry: published Effect services any host-free backend composes through `every-plugin/standalone`'s `compose()`. The wire went through a three-design review (minimal / full-spine / consumer-first, 2026-12-21) and the adjudications below are binding for the train leg. The prototype's record (the identity+trust subset in PR #1824's `sdk/record.ts`) is superseded by this schema; its per-version digest ledger survived review, several of its fields did not.

## Decision

**1. The key family.** Three wire forms, one derivation (the builder below; folding into `keys.ts`'s closed union happens at the train leg):

```
modules/<account>/<name>/manifest.json           — thin tag: the ledger
modules/<account>/<name>/versions/<v>.json       — immutable record, written once
index/<account>/modules/<name>.json              — discovery entry (ADR 0066's family)
```

The index key is deliberately **four segments**: the strict apps index parser (ADR 0066) rejects it, so an app and a module never collide on a directory key.

**2. The thin tag is a per-version digest ledger**, not ADR 0040's single digest:

```json
{ "schemaVersion": 1, "latest": "1.2.1", "records": { "1.2.1": "<sha256>", "1.2.0": "<sha256>" } }
```

Caret pins (`@^1.2.0`) need the version set; a single-digest tag cannot resolve ranges without a second document, and the ledger gives the catalog its version list for free. The spine design's slot-growth objection is recorded with a re-entry condition: a manifest growing into the hundreds of versions splits version *listing* out of the tag — the pins never move.

**3. The record schema** (immutable; everything not listed is stripped):

```json
{
  "schemaVersion": 1,
  "version": "1.2.1",
  "description": "card copy — catalog detail only, never in the index",
  "contractHash": "<sha256 of contract.json's published bytes>",
  "provides": { "tagIds": ["alice/search/Search"] },
  "requires": ["bob/indexer/NeedsSearch"],
  "compat": { "effect": "^4.1.0", "orpc": "^2.0.0-beta" },
  "placement": { "hostedUrl": "https://…" },
  "dir": "versions/<dirId>",
  "dts": "<SRI of dir/index.d.ts>",
  "program": { "entry": "<SRI of dir/program.mjs>" },
  "remote": { "entry": "<SRI of dir/remote-entry.mjs>" },
  "signature": { "algorithm": "ed25519", "publicKey": "ed25519:<base58>", "value": "<base64>" }
}
```

`remote` (added 2026-12-21, the carrier-tail review): the dual-entry build emits
a Module Federation remote entry beside the program main; the record pins its
SRI because the in-process carrier composes the module's own `Layer` straight
from the remote entry — there is no wire to re-hash, so the entry SRI is the
whole trust claim. Gated on the dual-entry build; until then the field is
absent and in-process is unavailable.

`slot` (added 2026-12-21, the install leg): `{ gateway, workspace }` — the
publisher's deployment location, so `bos modules add` derives the artifact
URLs (`bundles/<gateway-account>/<gateway>/<workspace>/<dir>/<artifact>`)
without a second resolution hop. The version dir's bytes are immutable
(#826), so stored coordinates never drift; verification stays with the
consumer (the SRI and the embedded `contractHash`), not with the location.

Deleted from the prototype, with the argument that deleted them:

- `name`, `publisher` — the key is the identity (namespace=signer); the signature covers the payload including the coordinate, so restating them is zero bits.
- `provides.rpc` — constant `true` in every record.
- `placement.selfHost` — placement is the consumer's decision made in compose; the publisher declares a hosted URL or doesn't.
- `program.health` — the carrier's announce handshake owns readiness.
- `requires[].as` / `requires[].compat` — `requires` is the flat list of required tag ids; the `as` binding is the module's own `requires` map, and cross-module skew closes transitively through every consumer's compat gate.

`contractHash` is defined once and checked three ways: **sha256 over `contract.json`'s published bytes** — the build emits the canonical serialization of the built contract (routes + schemas) once, immutably; compose re-hashes the *served* bytes at connect; `bos modules add` re-hashes the *installed* dts's embedded copy at install. One digest, three checks, no re-canonicalization anywhere.

`dir` is the #826 write-once artifact set: `versions/<dirId>/` holds the frozen copies (`index.d.ts`, `program.mjs`, `contract.json`), SRIs in the record, paths derived from `dir` — never stored.

**4. The signature.** The house block (`ManifestSignature`) reused verbatim; the canonical payload is the record minus `signature`, key-sorted stable serialization; verification order is digest → parse → payload re-derivation → ed25519 verify → contract connect check, all before `Layer.build`. The anchor is namespace=signer (ADR 0001) — the FastKV write under `modules/<account>/` is already account-signed; key-registry anchoring depth is deferred.

**5. Verification has one implementation.** The standalone SDK's `resolveRecord` owns ledger→pin→bytes→digest-before-parse; the everything-dev reader (`services/registry/modules.ts`) only reads, and `modulesRegistryPort` bridges it into the SDK's `RegistryPort` — so `compose({ registry: modulesRegistryPort() })` works inside a bos world and the spine never grows a second verifier. Signature verification attaches at `bos modules add` and at compose-before-use when key distribution lands. (Enforced 2026-12-21: a duplicate digest-verifier that had grown in the reader was deleted.)

**5a. The carrier tails.** Both shipped carriers (wire, program) converge on one tail — resolve placement → wire client → lifted client. A review (2026-12-21) confirmed the seam is URL-shaped, not carrier-neutral, and that the first genuinely second tail is an **in-process Module Federation carrier**: load the module's remote entry via the runtime's MF machinery (its `entryIntegrityPlugin`/`PinnedFetch` already verify entry integrity), build the module's own `Layer` under compose's scope, and provide it under the tag — whose runtime identity (the coordinate string) is the module's own `Context.Service` key, so no lift, no proxy. The record's `remote.entry` SRI field is the gate; `Placement` gains an `"in-process"` kind and the entryLayer forks at the tail only. No `CarrierPort` generalization — it would swallow registry/trust work that doesn't belong behind it. Phasing: phase 2/3, after the dual-entry build; wire stays the product (Decision 3), in-process the depth escape hatch, and the platform host remains MF-native in-process exactly as it is today.

**6. The install contract (`bos modules add`) is install, not regenerate.** The record carries a prebuilt, SRI-pinned `.d.ts` generated at the publisher's build; `add` = fetch ledger → resolve record (digest-verified) → verify the dts SRI → check the dts's embedded `contractHash` equals the record's → check its exported tag ids ⊆ `provides.tagIds` → write `node_modules/@registry/<publisher>__<name>/` (`package.json`, `index.js` = `tagFor(tagId)` stubs, `index.d.ts` = verified bytes). No schema compiler ships to consumers; publisher TS quirks stay publisher-side; a contract tweak is a new version, and versions are cheap.

## What this explicitly rejects

- **The single-digest thin tag** for modules — it cannot resolve range pins without a second document (the apps family keeps ADR 0040's shape; modules' pins are npm-ranged by design).
- **Regenerating types in the consumer SDK** — ships a compiler to every consumer and couples them to publisher toolchains.
- **Publisher-declared `selfHost`** — placement is the consumer's decision; the record declares capabilities (a hosted URL, a program entry), not permissions.
- **Storing catalog summaries on the wire** — the index entry stays fixed-shape; summaries derive at read time until the derived directory DB (ADR 0066's seed) earns them.

## Consequences

- The train leg writes three keys per module publish (manifest, record, index entry) in the existing atomic batch, signs the record, and emits `contract.json` + the dir set from the dual-entry build — Decision 5 ("the build is the publisher") executes here.
- The discovery scan (ADR 0066) lists `index/` and the strict apps parser skips 4-segment keys — modules appear in the directory only when their own parser reads them, so the families cannot contaminate each other.
- `bos modules add/list/search` read this family; the write path is the train leg's, and until it lands the prototype's demo registry stands in, clearly labeled.
- The prototype's ledger shape is promoted from expedient to wire; its deleted fields are deleted from the SDK's schema at the next touch.
