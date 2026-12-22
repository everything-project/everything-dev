# 0046 — The verification spine

Date: 2026-11-09 · Status: accepted (implemented — `everything-dev/verify`, `everything-dev/digest`, `bos verify`)

## Context

The runtime's distribution chain is a sequence of content-addressed claims:

```text
chain tx ────▶ config pointer ────▶ release record ────▶ slot version manifest ────▶ version dir ────▶ file
(signed)      (fingerprinted)      (thin tag, burned)    (SRI-pinned, dir-scoped)    (write-once)    (sha384)
```

Every layer is the same concept — an identity attests that some bytes hash to
some digest, and a consumer verifies one hop before trusting the next — but the
code represents it as twelve-plus bespoke verifiers across nineteen files
(`fetchVerifiedManifest`, `verifyRollbackSnapshot`, `verifySriForUrl`, the
`IntegrityRegistry`, SnapshotWatch's integrity monitor, the adopt legs, tenant
override checks, compose parity, the smoke gate, federation compat checks, the
train's truth gates, `bos verify`) and six digest identities over overlapping
inputs (`pointerFingerprint`, `deploymentFingerprint`, the compose variant
fingerprint, the compose digest, the lockfile digest, and the new version-`dir`
id). The fingerprint module's own header records the semantic merge of its two
hashes as "a future seam."

The cost is not aesthetic — each recent incident in this family is a symptom of
a forked representation:

- **The dead SRI gate (#642).** Two verification representations drifted: the
  integrity registry keyed by the fixed-name entry URL while the runtime fetches
  the hashed one, and the hook was never installed because the probe reached for
  an instance property that does not exist. A single verification engine keyed
  by resolved URL cannot fork this way.
- **#826 (rotting pins).** The immutability contract was represented in three
  places — hashed filenames, in-place uploads, cache-control classification —
  that disagreed; fixed-name files were overwritten under pins that promised
  forever. The fix (version directories, write-once enforcement) collapsed the
  representation for storage; the *verification* side still has twelve owners.
- **`ComposeDigestMismatchError`.** The compose manifest was read from the
  mutable slot root while the engine loaded pinned bytes — two layers reading
  the same artifact from different generations. The parity guard caught it, but
  only because the representation had forked enough to need a guard at all.

Separately, the chain has an **authenticity** asymmetry the integrity checks
cannot close: registry writes are NEAR-signed and action-indexed (on-chain
auditable), but CDN objects carry only content hashes. SRI answers "are these
the bytes the pin names," never "did the account that owns this runtime publish
them." The upload path is API-key *authorized*, not cryptographically
attributable after the fact — the first write of any key trusts the upload
service's authorization alone.

## Decision

1. **One verification engine.** A `Verifier` service (an `everything-dev`
   module consumed by the CLI and the host) with a single implementation of
   fetch → hash → compare → named-failure, returning `Verified` artifacts.
   Every bespoke verifier becomes a call with different inputs and the same
   engine; the error taxonomy collapses to yieldable tagged errors —
   `IntegrityMismatch`, `ProvenanceUnknown`, `SignatureInvalid` — the #642
   named-error wish, arrived at structurally.
2. **One chain walker, parameterized by depth.** `verifyChain(config, depth)`
   walks the spine: `pointer` (the config's pins resolve and their documents
   verify), `entries` (plus the pinned entry bytes), `files` (plus every file
   the manifests name). `bos verify` is a thin CLI over `files`; the smoke
   gate, the adopt transaction, and the publish truth gates call the same
   walker at shallower depths instead of hand-rolling their subsets.
3. **Digest identity consolidation.** One derivation module producing the
   composition identity — `pointerFingerprint` and `deploymentFingerprint`
   merge (the recorded seam), and every other digest derives from it or is
   renamed to say what it is.
4. **`Verified<T>` as a branded type.** Artifacts that have passed
   verification are branded values; downstream consumers take `Verified<T>`,
   so unverified bytes cannot flow into composition by accident. The type
   system carries the layer collapse.
5. **Signed manifests for distribution.** The deploy train signs each slot's
   version manifest with the runtime's publish identity (the publish key or
   custody wallet it already holds). The public verifying key rides the
   on-chain config — already signed territory, so rotation is a config
   publish. Signatures cover the canonical manifest bytes; individual files
   stay unsigned (they are already content-addressed under the manifest).
   The chain walker verifies attribution at every depth, making the CDN layer
   self-authenticating: "these bytes were published by whoever controls
   `dev.everything.near`," not merely "these bytes match the hash the config
   names."

## Consequences

- Every future integrity incident fixes in one place. The next dead-gate class
  — a verifier whose keying or reach silently drifts — becomes structurally
  impossible: there is one engine, one keying rule.
- The lifecycle reads as a spine of attestations: init resolves the chain,
  deploy extends it (signed), serve re-verifies it (watch, adopt, compose
  parity), verify audits it end to end, rollback re-publishes a verified
  prefix. Documentation and `GLOSSARY.md` adopt the vocabulary.
- Signed manifests add a schema field (additive — legacy manifests verify
  integrity-only while the rollout completes) and a key-record convention in
  the authored config. Consumers without signature support keep working;
  consumers with it gain attribution.
- Migration is opportunistic, not a flag day: new code uses the engine; each
  legacy call site moves when touched, and #642's revival lands *as* a
  migration (the hook becomes an engine consumer keyed by resolved URLs).
- What this does **not** do: collapse the storage artifacts (thin tags,
  version records, slot manifests, directories each earn their layer), sign
  individual files, or rewrite the deploy train's async core in Effect for
  purity — the handler boundary already bridges, and the deliverable is the
  shared engine, errors, and types.

## References

- #826 — parent republishes overwrite fixed-name bundle files (the rot; fixed
  by version directories, PR #828)
- #642 — `bos verify` chain proof + the dead entry-SRI gate (revival lands as
  an engine migration)
- #574 — slot-first pin resolution, old pins resolvable forever
- #546 — shared-singleton skew (the composition guard that inspired the
  named-error taxonomy)
- ADR 0001 — action-indexed registry writes (the chain layer's attestation)
- ADR 0034 — release composition and the thin-tag/version-record split
- ADR 0042 — the composition lockfile (a digest identity to consolidate)
- PR #828 — version directories, `bos verify`, the drift alarm

## Amendment (2026-11-28): two digests

The merge described above was not shipped: the pointer digest and the deployment
digest remain distinct (`everything-dev/digest`; `GLOSSARY.md` — *Digest identity*),
and "fingerprint" was renamed to "digest" throughout.

## Amendment (2026-12-18): the spine feeds the loader, never a side-channel

Plan 124 lands the engine consumer #642's revival promised, and settles its
topology: the spine's verified fetch is **consumed by the MF instance's
declared fetch hook** — a container's entry, chunk, and manifest requests
flow through the hook, which serves the spine's verified bytes (`pin` → one
network fetch → SRI compare → bundle cache → `Response`). There is no
out-of-band verify path beside it: the loader's old verify-cache flow, the
`IntegrityRegistry`'s loader-side side-channel, and `installIntegrityFetchHook`
are deleted — verification happens where MF itself loads bytes, so a load the
hook did not vet cannot exist. The registry survives only as the pin ledger's
backend (the deploy flow records pins; the spine consults them). Properties
this makes structural rather than enforced: one network fetch per pinned URL
(verify-then-discard forks are gone), fail-fast before any module executes,
and last-known-good serving only from cache bytes that satisfy the same pin.
The error taxonomy is the one this ADR named — `IntegrityMismatch` and
`ProvenanceUnknown` now carry actionable messages and are the only failure
exits the fetch hook can produce.

Two boundaries the implementation surfaced (2026-12-18): **manifest
documents are exempt from the fetch hook's verification** — their
authenticity is established at pin-resolution time (`resolveRemoteVersion`
checks the manifest against its own digest BEFORE any load), and an entry
pin a runtime registers must never be misread as the manifest's; and the
**entry script itself does not flow through the fetch hook on the node
path** (MF's `loadEntryNode` passes its script loader a hook without the
fetch stage), so the planes register a `loadEntry` handler
(`verifiedEntryLoader`) that fetches a pinned entry through the spine,
evaluates the verified bytes with the same vm.Script shape MF's own loader
uses, and returns the container exports — the bytes that pass the check are
provably the bytes that run, closing the verify-then-discard fork for the
entry bootstrap too. Unpinned entries (dev loopback) load MF's way. Naming: the service is the
runtime plane's **reference monitor** — the security term of art for the
always-invoked mediator that decides verified/unverified and fails closed
("integrity gate" reads the same); "spine" re-uses this ADR's chain
vocabulary for it, and `GLOSSARY.md`'s Verification-spine entry covers the
chain sense.

