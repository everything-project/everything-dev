# 0082 — The comment budget counts inline prose; JSDoc is documentation

Date: 2026-12-17
Status: Accepted

Depends on: the comment standard (`docs/agents/coding-standards.md` — "Comments: none in
implementation — `KEEP` earns it, `TODO` names a ticket") and the per-file ratchet shape
(`scripts/comment-budget.mjs`; adopted for handlers by [0077](./0077-handler-convention-ratchet.md)).

## Context

The comment budget enforces the no-comments standard mechanically: `pnpm run lint:comments`
fails any tracked file whose prose comment lines exceed its baseline entry, and new files
start at zero. The ratchet does its job — nothing grows.

But the ledger it guards drifted from the rule it enforces. At this decision the budget
covered 10,690 prose comment lines across 630 files, and classification showed:

- **7,816 lines (73%) were JSDoc doc-blocks** (`/** … */`), concentrated in the published
  packages (`packages/`, 6,002 lines) — API documentation on exported surface, not
  implementation commentary. The standard never defined JSDoc's status, so the script
  counted API docs as prose.
- **Only 54 lines carried the `KEEP:` marker** the standard requires for survival; 2,816
  lines were plain inline comments, mostly predating the convention. Zero `TODO`s of either
  kind existed.

The practical cost: the budget blocks any new comment in a legacy-heavy file while the
stock it protects is ~99% non-compliant with the standard that justifies the block.
Contributors adding legitimate API documentation to a published package fought the wall;
the stock the wall defends never shrinks ("clean as you work" only touches edited files).

## Decision

**The budget counts inline prose only. JSDoc doc-blocks are documentation, not commentary.**

1. A block comment whose raw text starts with `/**` is a JSDoc doc-block: exempt from the
   prose count and from the no-comments rule. Line comments and non-JSDoc block comments
   remain fully budgeted. The exemption is shape-based — the same pragmatism as the
   directive list (`// biome-ignore`, `@ts-expect-error`, …), which already escapes the count.
2. Exemption is from the **automated count, not from judgment**: a tautological docblock
   (`/** The slug. */` above `slug: string`) stays deletable on sight in review.
3. The `KEEP:` and `TODO(#issue)` contracts are unchanged — they govern inline prose, and
   an inline comment that survives does so only with a `KEEP:` prefix.
4. The baseline is regenerated under the new count (10,690 → 2,875 lines; 630 → 365 files),
   and the remaining inline-prose stock is audited under the delete-comment classification
   (tautology / stale / excuse / decision-record) as a dedicated pass.

## Consequences

**Positive.**

- The ledger guards only what the standard governs: writing API documentation on a
  published package no longer fights the budget, and the budget's remaining job — inline
  prose declines monotonically — is coherent with the rule that motivates it.
- The audit surface shrinks by 73% before any comment is deleted.

**Negative / accepted costs.**

- Tautological JSDoc escapes automated detection; it is review-time-only debt.
- A non-doc block comment written as `/** … */` also escapes the count. Collusion, not
  carelessness — the same acceptability bar ADR 0077 set for AST-escape hatches.

## References

- The script: `scripts/comment-budget.mjs`; the ledger: `scripts/comment-budget.baseline.json`.
- The standard: `docs/agents/coding-standards.md` ("Comments"), the book's short version
  (`docs/book/13-contributing.md`).
- The audit runbook: `.agents/skills/delete-comment/` (tautology / stale / excuse /
  decision-record classification, the ratchet-down procedure).
- The sibling ratchet: [0077](./0077-handler-convention-ratchet.md).
