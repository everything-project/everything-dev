# The sovereign provider — one alchemy program under any account

Plan for closing [everything-project/everything-dev#287](https://github.com/everything-project/everything-dev/issues/287). Grounded in the rat-stack reference (`ratstack.sh`), whose thesis is this issue's thesis: **an app and its cloud as one typed program** — Alchemy Layers carry their own infrastructure, vendors swap by one line, and the fence proves the claims in code rather than asserting them in prose.

## Where #287 stands (2026-12)

Delivered by the hosting arc: the `HostingAdapter` seam (ADR 0035), the fly adapter as an embedded per-stage alchemy stack (#1206), the deployments plane plugin (#1222), tenant self-service domain mapping (#1234), and the storage leg (`infra/alchemy.run.ts`, #402). The substrate credentials (`FLY_API_TOKEN`, `NEON_API_KEY`) are **operator-level runtime config** — the provisioner runs under the runtime operator's account for every tenant.

**The remainder is one sentence:** make the program run under *the caller's* account, and prove it.

## Pattern map — rat-stack practice → #287 acceptance

| #287 acceptance | rat-stack pattern | The work |
|---|---|---|
| One alchemy program declares the full provider; single command | One composition root: `apps/infra/alchemy.run.ts` is *the* Stack; every leg is a Stage in it | Fold `infra/alchemy.run.ts` (storage) and the hosting stages (compute, hostnames, data) into one program with one entrypoint and per-leg Stages |
| A second isolated stage comes up on a different account | Alchemy profiles are the account boundary ("auth via `alchemy profile edit`"; stage per deploy) | Prove stage #2 end to end under a second profile: deploy → silo loop, no shared state, no shared credentials |
| The platform's own production provider runs from this program | "Real projects take it the way they take a library" — the reference runs its own dogfood | Migrate the operator's production provider onto the program; delete the bespoke infra outside it |
| Self-hosting documented end to end | "Copy the floor, not the whole stack" — the floor is five fence pieces; surfaces are cartridges with removal guides | A self-host guide shaped as: floor (accounts, profiles, state store) then each leg as a cartridge with its push-in/pull-out |
| (the seam itself) | Vendor-swap Layers with both vendors tested (`DatabaseVendor`: D1 + Hyperdrive, same contract suite, swap = one line) | `HostingAdapter` fly/docker keep one contract suite; both adapters run it — fly live-verified, docker in CI |
| (nothing in the program is account-specific) | Boundaries enforced by tests, not prose: `no-core-adapters`, fixture tests, "product tokens stay out of the shared reference" | A boundary test: the provider program contains no platform account IDs, zones, or credential literals — credentials arrive only as props/profile env |

Two rat-stack ideas convert directly into **shippable code before any live work**:

1. **The purity test.** rat-stack's open question — "does importing `apps/infra/alchemy.run.ts` deploy nothing? not yet proven" — is a ticket we can close: a test imports the composition root and asserts plan-only (no network, no state writes), and a fixture demonstrates that removing a binding is a type error.
2. **The fence, not prose.** Account-agnosticism as a lint/test boundary (the pattern list above), so "nothing platform-specific in the program" is enforced, not remembered.

## Sequenced path

1. **Fold the composition root.** One program: storage + hosting stages + DNS adapters, per-leg Stages behind `HostingAdapter`. Pure refactor; the fly/live behavior must not change (the existing journey tests are the net).
2. **The provider fence.** Boundary test (no platform literals; credentials via props only) + purity test (importing plans, never deploys). Shippable immediately; it fences every later step.
3. **Per-tenant substrate credentials.** The design rides #1233 (shared state store): tenant-owned credential custody per ADR 0035 §5's tier map, so a tenant-owned stack is convergable from any instance. This is the issue's core design work — proposal first, then land behind the existing seam.
4. **The second-profile proof.** Stage #2 on a different alchemy profile: deploy → silo loop end to end, recorded as a conformed run in the guarantee ledger.
5. **Dogfood.** Move the platform's own production provider onto the program; the bespoke infra outside it is deleted (the issue's "no bespoke infrastructure sits outside it").
6. **Wildcard ACME DNS-01** (#1232) — the node-pattern end state for hostnames.
7. **The self-host guide** — floor-first, legs as cartridges, each with its removal step and the check that still passes.

Non-goal (unchanged from the issue): the pooled tier — #1046's nodes need no provider beyond the zone's own host.

## Relation to this stack

Landed in the same session: the fence ratchets (ADR 0076/0077) and the agent-context budget came from the same rat-stack study. The provider fence in step 2 is the same move one level down — a boundary enforced by tests, so the prose stays a pointer.
