# 0084 — The sponsor model: custody wallets hold JIT buffers over the tenant ledger

Date: 2026-12-22. Status: Proposed

Depends on: [ADR 0001](0001-fastkv-registry-namespace-signer.md) (namespace = signer), [ADR 0017](0017-session-gas-keys.md) (session gas keys are primary, the relayer is the fallback), [ADR 0061](0061-secrets-trust-model.md) (the namespace is the unit of ownership), [ADR 0062](0062-nodes-and-stages-tenancy-model.md) (everything running is a stage), [ADR 0079](0079-managed-tier.md) (the managed tier — tier caps are the deploy-time enforcement point), plan [125](../plans/125-deployment-economy-spike.md) (the deployment economy spike — this ADR formalizes its §2/§3/§4), #1252 (the decision ticket), #1464 (the subsidy in force), #1455 (WS4 auto-funded custody), #1733 (managed roots consume the allowance model).

## Context

The custody wallet conflates two planes. It is the **publish identity** (the TEE-held signer whose account *is* the deploy namespace — ADR 0001's machine-identity rule) and, accidentally, the **payer** (prepaid OutLayer balance, funded manually and one-directionally — `custodyFundUrl` — with no drain path anywhere in the repo). The consequences: an over-funded wallet strands money, an under-funded one blocks deploys (`wallet_underfunded` 402 carries the exact cost and a dashboard link), and the onboarding loop hits a freshly-minted zero-balance wallet (#1252's original complaint).

#1464 recorded the interim state: the platform covers stage-machine lease + first publish (the subsidy), the gate stays authoritative, and the move to user funds waits on this ADR — which must record both the **sponsor decision** and the **lease-pricing bound**. The precedents in-repo: the gas-key sponsor (the ephemeral relayer account auto-top-ups session keys under a per-user lifetime cap, `maxFundPerUser` 0.2 NEAR, with `funded_gas_key` rows as the only spend ledger today), the relayer's gas/deposit caps and `relayed_transaction` audit, and ADR 0079's tier-cap refusal at deploy with OTel rollups earmarked as the allowance feed. The agent-surface decision is settled (ADR 0073 — the harness owns the loop), and #1287's machine-mintable issuance is superseded: custody wallets stay 1:1 with humans who ran `bos login`.

## Decisions

1. **Identity ≠ funding ≠ metering.** The custody wallet is the signing identity only. Money lives in the **tenant ledger**; how much is allowed is policy (ADR 0079's tier caps, rate limits), not balance. The three questions every deployment asks get three different answers.
2. **The tenant ledger is the money plane.** Api-shell tables (the data plane owns durable state — plan 079's freshness rule), one ledger per tenant per network. Immutable entries — `grant | topup | draw | refund | adjust` — each with `source` (`subsidy | subscription | stake | self-pay | refund`), a subject (`publish | stage-lease | preview | storage`), and an idempotency key (hold-then-settle, the `owner_intent` pattern). **Funding-source tracking is mandatory**: platform money and user money are distinguishable per entry, so teardown refunds only user money.
3. **The sponsor is the ephemeral relayer account** — the third consumer of the one funded account (ADR 0017's "two sponsorship models share one funded account"; it already sponsors gas keys with balance monitoring). One funded account = one funding path to bound and monitor. A dedicated custody-sponsor is the scale-up if accounting separation ever demands it, not the start.
4. **Wallets hold JIT buffers, not savings.** On a `wallet_underfunded` 402 or a preflight probe below `MIN_GAS_BALANCE + margin`, the sponsor tops the wallet to exactly that bound (the 402 already carries the exact cost — that is the fill target). Caps: per refill (≤ 0.1 NEAR) and per wallet outstanding (≤ 0.5 NEAR). Platform-money buffers **sweep back** at stage teardown / namespace release — the drain path this ADR obligates as new machinery.
5. **The subsidy is a grant, not debt.** Ledger entries with `source: subsidy`, budgeted and reported; no billable relationship in v1. The sunset (#1464) is a ledger switch — grants stop, the failure path reverts to the funding link, loud, never a silent cliff.
6. **Gate precedence is preserved.** The submit-time check becomes `wallet buffer + ledger balance ≥ cost`, evaluated server-side; the sponsor fills the buffer and never bypasses the gate (#1252 q5). The preflight probe reports `platform-covered` while the subsidy is in force.
7. **The lease-pricing bound** (what #1464 asked this ADR to record): every consumption is a **metered ledger draw with a subject** — `stage-lease` is hours × tier, feeds from ADR 0079's OTel per-namespace rollups — and ADR 0079's tier caps remain the deploy-time enforcement point. The bound is "no off-ledger consumption"; unit pricing is decided at ledger build, not here.
8. **Payment tiers are ledger fills.** Subscription (recurring top-ups) is the default tier next; stake starts as ledger prepay (credit), not an on-chain position — yield-bearing/forfeitable stake waits until third-party gateways actually need economic security; self-pay (OutLayer dashboard funding) exists and stays the escape hatch with no platform caps.
9. **Abuse bounds**: mint/refill rate per user + org, mirroring `maxFundPerUser`'s lifetime cap and the `funded_gas_key` rows pattern; concurrent-stage ceilings per ADR 0079; the subsidy is a budgeted line item.
10. **The registry carries attestations, never the ledger.** An optional signed `economy` block on the discovery record (`tier`, `leaseState`, `fundedUntil`) lets third-party gateways decide serve/decline (load-bearing for #1733's runs-on-parent economics). Namespace = signer makes it self-authenticating. On-chain metering stays parked.

## Consequences

- The **drain/sweep path is built** — the first genuinely new machinery; it is what converts "custody wallet" from a savings account into a buffer.
- The 402 enriches: exact cost + ledger link, and the JIT top-up turns it into a ledger draw once the ledger lands.
- Refund honesty is enforceable by construction (funding-source tracking), not by policy.
- OutLayer's surface is untouched — fills are platform-side; upstream remains the wallet primitive (the 088 STOP rule survives: record upstream gaps, don't work around them).
- No agent or CI path changes: headless publishing rides the scoped publish delegate (plan 125 §9.1), and wallets stay 1:1 with humans.
- Follow-ups that consume this: the ledger build (api shell), the delegate mint, the preview ticket, and #1733 build item 1's allowance model.
- Alternatives rejected (with reasons) live in plan 125 §10: prepaid savings wallets, per-agent wallets by default, a dedicated custody-sponsor at start, the ledger on-chain.

## References

- #1252 · #1464 · #1455 · #1733
- Plan [125 — the deployment economy spike](../plans/125-deployment-economy-spike.md) (the source design)
- Plans [108](../plans/108-byo-agent.md) / [109](../plans/109-prompt-to-app-path.md) (the BYO-agent journey and its amendment notes)
