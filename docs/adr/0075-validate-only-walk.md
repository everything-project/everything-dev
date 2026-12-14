# 0075 — Resolution stays validate-only until digests version themselves

Date: 2026-12-13
Status: Accepted (the #1524 product call, maintainer-delegated in-thread)

Depends on: ADR 0041 (the approved boot snapshot — the no-network integrity check this decision protects), ADR 0046 (the verification spine — the digest vocabulary), ADR 0042 (the composition lockfile — the second stored-digest surface), #1475 (the parse-door stack — where validate-only came from), #1524 (the remainder ticket that raised the question).

## Context

#1475 moved the config surfaces onto Effect Schema: one parse door decodes every authored and published config, and the extends walk validates each node through it. That left a deliberate posture in `services/resolution/walk.ts`: **validate-only**. The door is authoritative for *acceptance* — schemas, strict subtrees, the SEC-01/07 plugin-key chokepoint — but the merge that composes the resolved config operates on the raw authored values, and `rebuildOrderedConfig` (`merge.ts`) writes them out in merge order. The door's decoded values type the errors and the handlers; they never become the resolved document.

The alternative — **merged-decode** — would make the walk merge decoded outputs, so every resolved value is schema-normalized. That is the cleaner end state (#1475's proposed shape, "schema composition replaces merge surgery"), and the natural reading of "one parse door" is that consumers receive decoded data. So why does validate-only exist?

Because two stored artifacts pin the resolved config's *shape*:

- **The boot snapshot** (ADR 0041) stores the resolved config and recomputes `pointerDigest` from it at load; a mismatch refuses the snapshot loud. Degraded boot — the outage rung — serves only snapshots that pass this check.
- **The composition lockfile** (ADR 0042) carries `pointerDigest` as its identity and recomputes it the same way.

`pointerDigest` (`registry/digest.ts`) walks the config's pin coordinates in traversal order. A merged-decode walk changes the resolved document's key order (decoded struct fields follow schema order, not authored merge order), so the traversal yields different part sequences, so the recomputed digest over *already-stored* snapshots and lockfiles changes. Every snapshot written by a pre-change writer then fails its own integrity check: a host upgraded mid-outage would refuse the exact generation it verified minutes earlier — the failure ADR 0041 exists to prevent, triggered by a refactor. The #1475 gate ("byte-identical resolution; `.bos/bos.resolved-config.json` diffs clean") is this same hazard in gate form.

## Decision

**Validate-only is the walk's posture, deliberately, until the digest vocabulary versions itself.**

1. The door stays the acceptance authority; the merge domain stays the authored values; `rebuildOrderedConfig` stays the resolved document's writer. Schema conversions (contract, config surfaces, #1524's remainder) must never move bytes: any conversion that changes the resolved document's serialization is wrong, not incomplete.
2. Merged-decode is unblocked by exactly one thing: **a versioned digest vocabulary with a migration story.** The snapshot envelope already carries `schemaVersion: 2` — but it versions the envelope schema, not the digest inputs. When the walk goes decode-merging, `pointerDigest`'s input contract changes, so the change must bump the stored-digest surfaces (snapshot `schemaVersion`, lockfile) and teach their readers to verify across the old and new vocabulary — migrate-on-read or dual-verify — before any writer ships the new order. Until that exists, decode-merging is refused in review, not deferred informally.
3. Canonicalization, when someone needs schema-ordered output (diffing, publishing, debugging), is an explicit serialization step at that consumer — never a change to the walk's merge domain.

## Consequences

**Positive.**

- The stored digest surfaces stay byte-stable across every schema-library and schema-shape conversion; the outage rung cannot regress from a refactor.
- The #1475 "byte-identical resolution" gate remains mechanically checkable (diff the resolved doc) rather than judgment-based.
- The conversion work in #1524 needs no coordination with the snapshot/lockfile surfaces — it cannot touch them.

**Negative / accepted costs.**

- Consumers of resolved configs receive raw values, not decoded ones: the door's decoded output is advisory (types, errors, strict reports) until the walk moves. The `*Of` accessor soup #1475 wants dead survives a little longer on this surface.
- The walk carries two vocabularies (validate-decoded, merge-raw) that a reader must keep separate — this ADR is the pointer.

## References

- The question, raised as a product call: #1524 ("Explicitly out of scope / product call").
- The posture in code: `packages/everything-dev/src/services/resolution/walk.ts` (validateNode), `merge.ts` (rebuildOrderedConfig), `serialize.ts` (the resolved doc writer).
- The integrity checks that pin the bytes: `packages/everything-dev/src/services/snapshot/schema.ts` (`snapshotDigestMatches`), `services/lockfile/schema.ts`.
- The digest vocabulary: `packages/everything-dev/src/services/registry/digest.ts` (pointerDigest).
