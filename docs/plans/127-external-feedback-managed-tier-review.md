# 127 — External feedback review: the managed-tier direction (2026-12-31)

Written against commit `7a3b6a2af`. Source: an external architecture review of
everything.dev's hosting direction (managed runtime hosting on Fly, automatic
platform upgrades, release channels, billing). This plan is the recorded verdict:
what the feedback rediscovers, what it genuinely adds, and what it proposes that
the repository has evidence against. It creates no new direction — it attaches
the feedback's usable ideas to the decisions that already own them.

## Already decided — the feedback converges with the ledger

The feedback's core proposal (universal image + one Fly App per application +
one control plane + scale-to-zero + wildcard `fly-replay` routing + automatic
fleet upgrades + compatibility ranges) is, almost point for point, [ADR 0079](../adr/0079-managed-tier.md)
built on [ADR 0035](../adr/0035-deploy-console-hosting-adapter.md), [ADR 0062](../adr/0062-nodes-and-stages-tenancy-model.md),
and plan [078](./078-silo-fly-spike.md). The overlaps, named:

| Feedback proposal | Where it already lives |
|---|---|
| Shared / dedicated / self-hosted tiers | ADR 0079 §1: `overlay \| managed \| self` — same security carve-out (overlay is ui-only because Effect Context and Module Federation are not sandboxes) |
| Deployment rings, canary → % fleet, auto-rollback | ADR 0079 §2: the Microsoft ring model over the fleet reconciler |
| Compatibility ranges per shared dependency | ADR 0079 §3: `requiredVersion` ranges in the release manifest, the `converge-only \| rebuild-required` fold — stronger than the feedback's per-plugin manifest, because it reuses the federation runtime's own negotiation |
| Content-addressed, idempotent builds | ADR 0079 §4: `BuildOrchestrator`, the alchemy resource property applied to compilation |
| Fly as implementation detail behind a seam | ADR 0035 §2: `HostingAdapter`; the Railway adapter deliberately never built (ADR 0079 §9) |
| Reconciler over imperative deploys | ADR 0035 §4 and ADR 0079 §10: every managed-tier entity is declarative desired state |
| Scale-to-zero, idle ≈ free | ADR 0035 §5 tier map; usage rollups from OTel (ADR 0079 §8) feed #1733's allowance model |
| Control plane as plugins of the same framework | Already true — the deployments plane is `plugins/deployments` (plan 079), the console is a composed route |
| Publish / deploy / host as three operations | Already the model: `bos publish` (config) vs `bos deploy` (the train) vs the hosting adapter; `bos rollback` ships |

The feedback's section 12 monorepo sketch and section 13 sequencing are already
superseded by ADR 0079's MVP and ticket breakdown (`.scratch/managed-tier/`).

## Adopted — genuinely new ideas worth recording

1. **The lineage reverse-dependency index.** When a parent runtime publishes,
   the platform should know which descendants might need refreshing, diff each
   descendant's *effective* (resolved) composition, and skip the ones whose
   overridden slots mean nothing actually changed. Today the chain is walked
   upward only (each child resolves its own parent at boot/adopt); nothing
   indexes the downward edge. This is the missing trigger map for ADR 0079 §2's
   reconciler: without it, "the parent published" cannot fan out to the fleet
   cheaply. Records as direction; lands with the fleet reconciler's event
   vocabulary (ADR 0078's ledger is the natural home for the effective-manifest
   diff). Related open item: transitive `extends` resolution depth
   (target-state open questions).

2. **Release channels as product surface.** The rings exist; what is not
   recorded is the channel *pointer* vocabulary — `stable / beta / canary` as
   named, immutable, per-release pointers a composition can pin or follow.
   Cheap to add on top of ADR 0034's release manifest (a channel is a pointer
   row, resolved like any other pin). Default `stable`; opt-in follows ring 0.

3. **A provider-independent credit ledger.** Target-state's economy section
   covers who-pays-whom and staking; the ledger idea (Stripe / NEAR / USDC →
   one credit balance → entitlements) is a concrete shape for #1733's open
   billing question and enables sponsored hosting (a DAO funds a collection of
   applications without owning their configs). Recorded under the economy
   layer's open design space, not decided here.

4. **The public alchemy resource (self-host as a library).** Related to plan
   [sovereign-provider](./sovereign-provider.md) — the remaining work there is
   "the program runs under the caller's account." The feedback's
   `Everything.Runtime(...)` resource (managed mode → control plane; BYO mode →
   own Fly) is the developer-facing packaging of exactly that end state, with
   the same resource serving both. Sequenced after sovereign-provider's step 3
   (per-tenant substrate credentials); not a separate architecture.

5. **Cold-start budget and resolved-artifact caching.** The feedback's
   benchmark list (boot, config + inheritance resolution, module fetch, Effect
   layer construction, DB connect) is a real work item once the fleet exists —
   scale-to-zero economics make every wake pay the boot cost. Plan 014
   (extends-chain caching) is the dev-side cousin; the production-side cache
   belongs to ADR 0079's build/release plane, where artifacts are already
   content-addressed. Record the budget, measure on plan 078's stage.

## Rejected or corrected — where the feedback meets measured evidence

1. **The bootstrap/runtime split with a remotely-loaded host.** The feedback's
   section 3 proposes a thin image whose host is a versioned remote module, so
   the image "rarely changes." The repository has direct evidence against:
   the nightly start plane (#1598) proved an image may never load host bytes
   built by a foreign release — image and host bundles move only as one atomic
   unit (the release ledger, ADR 0078). The image-as-boring-bootstrap model is
   recorded as rejected; the *upgrade-frequency* goal it serves is met by the
   rings + converge-only release classification instead (most releases never
   replace a machine at all).

2. **In-process backend hot replacement (Effect generation swapping).** The
   feedback proposes swapping runtime generations inside a long-lived process
   and correctly caveats ESM/module-federation disposal. The platform's
   measured answer is already recorded: backends are boot-frozen (ADR 0049),
   the UI swaps hot, and convergence for backends is instance replacement —
   blue/green per stage, plus the stalled-adoption self-replacement that ships.
   The open remainder is only request drain and disposal polish
   (target-state open questions); the in-process swap for arbitrary backend
   modules stays rejected.

3. **Billing prices and tier tables.** Explicitly product positioning in the
   feedback, not validated against the image floor (plan 078: 2 vCPU / 2 GB
   minimum). No doc carries them; economics stay deferred to #1733.

## Doc corrections found during this review

- The ADR index's row for [ADR 0035](../adr/0035-deploy-console-hosting-adapter.md)
  said `Proposed (partial …)`; the record itself was amended to **Accepted**
  (2026-12-01 — the Fly adapter shipped). The index row is corrected in this
  plan's commit.
- The ADR index's number-assignment note ("next free is **0078**") was stale;
  corrected to the current next free number.

## Verification

Docs-only change: `pnpm run docs:check`. No code, no tests. The adopted items
graduate into ADR/plan work through their existing owners (ADR 0078/0079 for
the index and channels, #1733 for the ledger, sovereign-provider for the
resource) — this plan closes as pointer-only once those records absorb them.
