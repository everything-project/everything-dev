# Plan 125: The deployment economy — identity, funding, previews (design spike)

> **Deliverable is this document.** Nothing implements. It supplies the answers
> that plan 088 phase 2, plan 109 WS4 ([#1455](https://github.com/everything-project/everything-dev/issues/1455)),
> and the [#1252](https://github.com/everything-project/everything-dev/issues/1252)
> ADR each formalize — **one sponsor model, cited not forked** (109 WS4's own rule).

## Status

- **Priority**: P1
- **Effort**: M (design only)
- **Risk**: LOW (nothing builds)
- **Category**: direction (economy + identity)
- **Planned at**: commit `454f737a3`, 2026-12-22
- **Feeds**: [#1252](https://github.com/everything-project/everything-dev/issues/1252) (sponsor ADR) ·
  [#1464](https://github.com/everything-project/everything-dev/issues/1464) (subsidy sunset) ·
  [#1287](https://github.com/everything-project/everything-dev/issues/1287) (superseded 2026-12-22 —
  §5 hibernates its issuance questions) ·
  [#1455](https://github.com/everything-project/everything-dev/issues/1455) (WS4 auto-funded custody) ·
  [#1733](https://github.com/everything-project/everything-dev/issues/1733) build item 1 (managed roots'
  "no-token identity + allowance/billing model")
- **Depends on**: nothing (read-only design). Context: ADRs 0001/0017/0061/0062/0079,
  plans 078/079 (stage plane), 086 (credential gate, DONE), 088 (TODO), 108, 109.

## Why this matters

The operator's framing (2026-12-22): custody accounts are excellent publish
identities and terrible savings accounts. Funding is manual and
one-directional (`custodyFundUrl`, `custody-signer.ts:31-33`), there is **no
drain path anywhere**, so an over-funded wallet strands money and an
under-funded one blocks deploys (`wallet_underfunded` 402). The relayer is the
right payer for most things; the user-facing shapes (stake / monthly /
opt-in self-pay) are all just "who fills the pot". And PR previews need
ephemeral identity — sometimes without the user's publish permission at all.
[#1733](https://github.com/everything-project/everything-dev/issues/1733)
build item 1 already names the gap; ADR 0079 names the enforcement point
(tier caps refused at deploy) while deferring billing to a design — this is
that design.

## The thesis (one line)

**Identity and funding are different planes; the ledger is the plane where
money lives.** A custody wallet should be a *signing identity holding a
bounded buffer*, not a savings account. Every payment shape (subscription,
stake, self-pay) is a ledger-fill mechanism. Previews reuse the tenant's
namespace through scoped delegates instead of minting accounts. The registry
carries a signed economy attestation — never the ledger itself.

## Current state (verified 2026-12-22)

| Fact | Evidence |
|---|---|
| Custody wallet = TEE-held key, unique per (userId, network); its hex account **is** the deploy namespace (machine-identity rule) | `plugins/auth/src/db/schema.ts:453-469`; `preflight.ts:386-429` |
| Funding is manual, one-directional; no sweep/drain exists | `custody-signer.ts:31-33` (fund URL); `:47-102` (`MIN_GAS_BALANCE` 0.05 NEAR probe + submit gate) |
| The only spend-limit ledger today is gas-key sponsorship (per-user lifetime cap, fund rows) | `funded_gas_key` table (`plugins/auth/src/db/schema.ts:422-440`); `maxFundPerUser` 0.2 NEAR (`better-near-auth/src/types.ts:200-216`) |
| The ephemeral relayer already sponsors: auto-top-ups session keys, caps gas/deposit, audits every relay | `better-near-auth/src/index.ts:1763-1890` (relay + caps), `:2136-2249` (sponsor fund), `relayer_key`/`relayed_transaction` tables |
| Deploy keys are permission-scoped API keys with namespace metadata; the custody credential is gated by `custody: ["read"]` | `plugins/auth/src/services/api-keys.ts:126-169`; plan 086 (DONE) |
| Tier caps at deploy are the designated paid-tier enforcement point; billing deliberately deferred | ADR 0079 §8 ("a descriptor exceeding its tier's caps is refused at deploy"; OTel rollups → allowance model), `services/deploy/tier.ts` |
| Stages are the designated preview seam; no PR-preview flow exists today | ADR 0062:24 ("a future preview"); stage plane plans 078/079; per-PR CI runs `ci.yml` only |
| FastKV sidecar records fit the existing key family; namespace = signer | `services/registry/fastkv.ts:83-120` (well-known-key seam); `deploys/<ts>.json` audit-record pattern (ADR 0034) |
| Env-var custody credentials unbuilt; issuance vocabulary stops at `custody: ["read"]` | plan 088 TODO; `BOS_CUSTODY_API_KEY` has zero matches in `src/` |

## The design

### 1. Split the planes: identity ≠ funding ≠ metering

Every deployment asks three questions, answered by different machinery:

- **Who signs?** The custody wallet (or session/delegate/key paths) —
  unchanged. ADR 0001's namespace = signer makes this ownership.
- **Who pays?** The tenant ledger (new, platform-side) plus the wallet's
  bounded buffer (JIT-filled from the ledger). The relayer stays the
  browser-plane sponsor (ADR 0017); the planes never compose, by protocol.
- **How much is allowed?** Tier caps, rate limits, quotas (ADR 0079's refusal
  gate; the host security middleware's per-key buckets) — policy, not money.

The custody wallet stops being a savings account the moment draws route
through the ledger.

### 2. The tenant ledger (one place money lives)

Durable state belongs to the api shell's data plane (plan 079's freshness
rule — the deployments plugin stays stateless), so: **ledger tables in the api
shell, per tenant (user first, org later, ADR 0028's surface), per network.**

- Immutable entries; balance is a projection. Entry kinds:
  `grant | topup | draw | refund | adjust`, each with `source`
  (`subsidy | subscription | stake | self-pay | refund`), amount, subject
  (`publish | stage-lease | preview | storage`), and an idempotency key.
- **Funding-source tracking is mandatory.** Platform money vs user money
  must be distinguishable per entry — teardown refunds only user money, and
  subsidy recovery is honest accounting, not a silent clawback.
- The pre-send hold pattern already exists in-repo: agent-connect's
  `owner_intent` table (idempotency keys, 15-min TTL holds). Draws use the
  same hold-then-settle shape.
- Metering feeds from ADR 0079's OTel per-namespace rollups; the ledger is
  where meters settle into balance.
- **The gate stays authoritative** (#1252 q5): the submit-time check becomes
  `wallet buffer + ledger balance ≥ cost`, evaluated server-side, never
  bypassed. Subsidy fills; it never waives.

### 3. Custody wallets become buffers — the sponsor decision (answers #1252)

The five design questions, answered:

1. **Who sponsors** — the **ephemeral relayer account**. It is already the
   gas-key Sponsor with balance monitoring and low-balance thresholds; ADR
   0017's "two sponsorship models share one funded account" — custody becomes
   the third consumer, not a second funding path to bound. A dedicated
   custody-sponsor account is the scale-up if accounting separation ever
   demands it; start with one funded account.
2. **How much** — a **JIT buffer, not prepaid credit**. On a
   `wallet_underfunded` 402 or a preflight probe below
   `MIN_GAS_BALANCE + margin`, the sponsor tops the wallet to exactly that
   bound. The 402 already carries the exact cost — that is the fill target.
   Caps: per-refill (e.g. ≤ 0.1 NEAR) and per-wallet outstanding (e.g.
   ≤ 0.5 NEAR). The wallet never holds meaningful float; the ledger holds
   the balance.
3. **Recovery/repayment** — draws hit the ledger; the subsidy is a **grant**
   (growth budget, budgeted, reported), never debt — no billable
   relationship in v1. Platform-money buffers drain back at stage teardown /
   namespace release: the sweep path that today does not exist.
4. **Abuse bounds** — mint/refill rate per user + org (mirror
   `maxFundPerUser`'s lifetime cap and the `funded_gas_key` rows pattern),
   concurrent-stage ceilings (ADR 0079), the subsidy as a budgeted line item.
5. **Precedence** — unchanged and load-bearing: the submit-time gate is
   authoritative; sponsorship fills the buffer only. The preflight probe
   reports `platform-covered` while the subsidy is in force (#1464).

The subsidy sunset (#1464) is a ledger switch: grants stop, the failure path
reverts to the funding link — loud, never a silent cliff.

### 4. Payment tiers = ledger fills

| Tier | Fill | Caps | Refund | For |
|---|---|---|---|---|
| Free/subsidy (default **now**) | ledger grants | ADR 0079 ceilings + rate limits | n/a (platform money) | onboarding, agents, previews |
| Subscription (default **later**) | recurring ledger top-ups | quota; overflow → 402 with ledger link | prorated credit | "platform pays most things" |
| Stake / prepay | one-shot ledger credit | none beyond balance; optionally gates issuance tiers | full (user money) | power users; sybil collateral |
| Self-pay (escape hatch) | wallet funded directly — OutLayer dashboard, exists today | none beyond chain | user's own funds | high-volume; BYO-crypto |

Build order: self-pay exists; **subscription next** (ledger + quota
enforcement at the tier gate); **stake last** — and start as ledger prepay
(credit), not an on-chain position. Yield-bearing/forfeitable stake
(target-state's "staking float" and "stake-to-run-infra") waits for
third-party gateways that actually need economic security.

### 5. Machine-mintable issuance — deferred design (supersedes 088 phase 2)

**Activation condition**: only when an app must own a *standalone,
self-owned* namespace before its human exists — an anonymous prompt→link flow
whose identity is later claimable. Previews and anonymous links are served
from the **platform's own wallet** through the namespace pair (§6): one
signer, unlimited namespaces, no per-app minting; "claim" is a republish
under the user's wallet (content is portable — bundles + config). Custody
wallets stay 1:1 with humans who ran `bos login`. The recorded answers for
the day the condition fires:

- **Mint**: a platform endpoint authenticated by an API key carrying
  `{ custody: ["issue"] }` (plan 086's vocabulary, minted deliberately)
  returns the wallet record for one network. If 088 phase 1 lands as the
  fallback path, its env-var names (`BOS_CUSTODY_API_KEY` / `_ACCOUNT` /
  `_NETWORK` / `_WALLET_ID`) stay stable (088's maintenance note).
- **Wallet mapping**: per-sponsor wallet per network stays the **default**
  (status-quo shape, no OutLayer wallet sprawl); per-agent wallets are
  opt-in when blast radius demands. The STOP rule stands: if OutLayer's
  surface doesn't expose cheap N-wallet issuance, the design records the
  gap instead of working around upstream — wallet issuance is upstream's
  primitive.
- **Revocation**: revoke the issued key (existing `deleteApiKey`); the wallet
  stays OutLayer-side; residual risk documented (086's rotation note).
  Compromise exposure is bounded by the buffer cap — platform money, not
  user funds.
- **Delivery**: the operator's secret store only; no platform-side
  secret-delivery channel in v1 (088's rule). The BYO-agent-native delivery
  is the scoped publish delegate (§9.1) — a revocable key with no payment
  power — not the combined signing+spending `wk_`; 088 phase 1's env-var
  ingestion stays as the operator fallback for wallets a secret store
  already holds.
- **Funding-policy hook**: the mint response carries
  `{ refill: "jit-buffer" | "self-pay", cap }` — the sponsor applies it at
  registration. This is where a sponsor's top-up policy attaches (088's
  question 5), with ADR 0017's per-user caps as the in-repo precedent.

### 6. Previews: a namespace, not an account

A PR preview needs (a) identity that doesn't touch production, (b) permission
that doesn't require the user's custody credential, (c) money that can't run
away, (d) death.

- **Identity — reuse the namespace pair.** The unit of ownership is
  (account, gateway) (ADR 0061), and ADR 0062 already reserves "a future
  preview" as a stage. **Preview = `(tenant account, pr-<n>.preview.<zone>)`** —
  the same wallet signs, the gateway segment differs, so the production
  FastKV record `index/<account>/<gateway>.json` is never clobbered, and the
  binding resolver's longest-suffix lookup already gives the more-specific
  preview hostname precedence over the zone apex. The substrate is ADR 0079's
  managed tier: a platform-spawned stage (`bos stage deploy` is most of the
  machinery), lease drawn from the ledger under subsidy caps.
- **Permission — scoped delegates, already decided.** The target-state
  default path records it: child CI signs with a **scoped publish delegate** —
  the deploy-key pattern extended to FastKV writes, minted from the custody
  wallet, scoped to account/gateway, revocable, one CI secret, no raw NEAR
  key anywhere. Concretely: a `previews: ["write"]` permission (same
  vocabulary as 086/088) grants stage deploy/destroy on the preview zone,
  binding-row mint (`ephemeral: true, ttl`), and publish under the preview
  namespace only. It is never exchangeable for the custody credential —
  plan 086's gate is the proof (only `custody: ["read"]` passes those
  endpoints). This is the answer to "we don't always have the user's
  permission to publish": the delegate carries write scope, not the wallet.
- **Money — the ledger with preview caps.** Draws (`preview`) under
  per-tenant concurrent-preview and monthly-compute caps; the subsidy covers
  the free tier; ADR 0079's auto-stop bounds runaway machines.
- **Death — two paths, one sweep.** A PR-close webhook destroys the stage
  (alchemy `Destroy` leaves no residue per 078) and releases the binding; a
  **TTL sweep** catches webhook-less closures. Buffer drains follow §3.
- **Promotion** — a preview is content, not state: promotion is a normal
  publish under the production namespace. The stalled-promotion guards
  (#1460/#1461) belong to the train, not the preview.
- **The ephemeral-account exception.** A standalone agent-built app with no
  user namespace yet — the "no permission to publish" case taken literally —
  gets a machine-minted custody wallet (§5) publishing under its own hex
  account + a platform preview gateway: JIT-funded, TTL'd, platform-owned,
  opt-in. **#1706 is the long-run price drop for exactly this**: if `.near`
  names become gateways, the wallet's own account becomes a servable address
  and ephemeral namespaces need no ICANN domain at all. TLS/resolvability
  blockers mean it changes nothing near-term — record the direction, build
  the namespace-pair default now.

### 7. The registry's role: attestations, not the ledger

- **The ledger stays platform-side** (api shell DB). FastKV writes cost gas;
  on-chain metering is the open item target-state already parks
  ("metering/fee hooks on writes" — leave it parked).
- **What the registry should carry**: an optional signed `economy` block on
  the discovery record (`index/<account>/<gateway>.json`) —
  `{ tier, leaseState, fundedUntil }` — so **third-party gateways can decide
  serve/decline**. This becomes load-bearing with #1733's runs-on-parent
  economics (each root carries its children's processes — a gateway serving
  an unfunded tenant incurs the cost). Namespace = signer makes the
  attestation self-authenticating: the same property #1706 leans on for
  ownership proof, and the same additive-record pattern as `versions/<v>.json`
  (ADR 0034) over the well-known-key seam (`fastkv.ts:83-120`). An absent
  block means the status quo — serve at the gateway's own policy.

### 8. Edge cases (the checklist)

| Case | Answer |
|---|---|
| Over-funded wallet (user self-pay) | User's money; withdrawal stays OutLayer-side (dashboard); the platform never sweeps user funds — funding-source tracking makes this enforceable |
| Over-funded buffer (platform money) | Sweep at teardown/namespace release; the per-wallet cap bounds the float |
| Under-funded at submit | 402 with exact cost + fund link (exists today); the JIT top-up converts it into a ledger draw once §2 lands |
| Subsidy sunset | Ledger switch; loud failure with the funding link (#1464) — never a silent cliff |
| Compromised deploy/preview key | Revoke (exists); blast radius = scoped permissions; the custody credential is unreachable (086's gate); buffer loss ≤ cap |
| Compromised custody credential | Rotation is OutLayer-side; re-registration returns the existing wallet (086's note); ledger unaffected |
| PR closed without a webhook | TTL sweep: binding release + stage destroy + the metered draw settles |
| Preview storm (50 PRs at once) | Concurrent-preview cap per tenant; excess refused loud at mint — never silently queued |
| Orphaned stage infra (Neon projects, machines) | Alchemy `Destroy` covers (078: destroy leaves no residue); the sweep re-runs destroy idempotently |
| Gas-price volatility | The buffer margin is a config constant reviewed alongside `PUBLISH_GAS`; caps scale with it |
| Multi-network | Ledger per (tenant, network); wallets are already (userId, network)-unique |
| Org vs user | Ledger owner is the user first; org-scoped ledgers ride ADR 0028's org delegation — later |
| Machine-identity rule vs delegates | Untouched: delegates sign for the same wallet account; the authored `account` check (`preflight.ts:386-429`) still passes — previews change the gateway segment, never the account |
| Suspended/abused tenant | Ledger freeze (refuse draws, fail loud at the tier gate); stages auto-stop (ADR 0079); subsidy grants halt |
| Refund / chargeback | Ledger entries are immutable; refunds are `refund`/`adjust` entries; no on-chain reversal |
| In-app agent money | agent-connect's owner-signed policy + revocable `ngt_` grants is already the right shape (owner_intent holds, idempotency keys); the platform's fee rides the solver spread (target-state revenue surface 3) — out of scope here |

### 9. Landing order (cite, don't fork)

1. **The scoped publish delegate mint** — target-state graduation backlog
   item 3: extend `createDeployKey`'s mint route from bundle uploads to
   FastKV-write scope, scoped to account/gateway, revocable. This is the
   headless BYO-agent primitive: CI and remote agents hold one revocable
   `api_`-family key — no raw NEAR key, no combined signing+spending `wk_` —
   and it is the same credential previews consume (§6). Headless publishing
   already exists today via the FCAK publish key (`bos login --key`); this
   replaces the raw-key CI secret with the posture the target state records
   ("no plaintext private keys in CI, ever").
2. **#1252 ADR** — [ADR 0084](../adr/0084-sponsor-model-custody-funding.md)
   (`Status: Proposed`) formalizes §3: sponsor = the ephemeral relayer
   account, JIT buffer (not prepaid savings), subsidy = grant not debt,
   abuse bounds, gate precedence — plus the lease-pricing bound #1464
   requires.
3. **#1455 (109 WS4)** — the auto-funded-custody design doc cites this
   spike's §2/§3; one sponsor model.
4. **#1287 — superseded (2026-12-22)**. Phase 1 (env-var `wk_` ingestion)
   is dropped: FCAK publish keys cover headless publishing today, and the
   custody-mode posture is the delegate mint (step 1). Phase 2's issuance
   questions hibernate in §5 behind an activation condition — needed only
   for apps born without a human, which today's flows never produce
   (anonymous links ride the platform wallet's namespace pair, §6). 108
   phase 3 / 109 WS3 carry amendment notes pointing at step 1.
5. **Preview ticket (new)** — scoped preview delegates + ephemeral bindings +
   TTL sweep on the stage plane; depends on 1+2; rides #1733's managed tier.
6. **Registry economy attestation (new)** — after 084's discovery work;
   an additive discovery-record field.
7. **Ledger build (new)** — api-shell tables, hold-then-settle draws, the
   tier-gate refusal wired to balance, OTel rollups as the metering feed;
   the subscription fill follows. #1733 build item 1 consumes it.

### 10. What this spike rejects

- **Per-PR NEAR accounts as the default** — account-creation cost, wallet
  sprawl, mint-rate abuse, link rot; the namespace pair gives previews for
  free. Ephemeral accounts remain the opt-in path for standalone
  agent-built apps (§6).
- **The ledger on-chain** — gas per entry; metering stays parked;
  attestations only (§7).
- **Platform-side secret delivery** — 088's rule; operator secret stores are
  the channel.
- **Subscription billing integration now** — ledger first; fill mechanisms
  (Stripe / Intents / crypto-in) are pluggable later and out of scope.
- **Custody wallets as savings accounts** — the stranded-funds failure mode
  this spike exists to close: buffers bounded, user self-pay money stays
  the user's.

## References

- **Issues**: [#1252](https://github.com/everything-project/everything-dev/issues/1252) ·
  [#1464](https://github.com/everything-project/everything-dev/issues/1464) ·
  [#1287](https://github.com/everything-project/everything-dev/issues/1287) ·
  [#1455](https://github.com/everything-project/everything-dev/issues/1455) ·
  [#1706](https://github.com/everything-project/everything-dev/issues/1706) ·
  [#1733](https://github.com/everything-project/everything-dev/issues/1733) ·
  [#1731](https://github.com/everything-project/everything-dev/issues/1731) /
  [#1732](https://github.com/everything-project/everything-dev/issues/1732) (managed tier on-ramp)
- **Plans**: [078](./078-silo-fly-spike.md) / [079](./079-deployment-plane.md) (stage plane) ·
  [086](./086-custody-credential-gate.md) (DONE) · [088](./088-headless-custody.md) ·
  [108](./108-byo-agent.md) · [109](./109-prompt-to-app-path.md) (WS3/WS4)
- **ADRs**: 0001 (namespace = signer) · 0017 (gas keys, relayer fallback) ·
  0028 (org permissions) · 0034 (release manifest) · 0061 (trust model) ·
  0062 (tenancy) · [0079](../adr/0079-managed-tier.md) (managed tier, Proposed)
- **Code**: `custody-signer.ts` · `deploy/preflight.ts` · `services/deploy/tier.ts` ·
  `plugins/auth/src/services/api-keys.ts` · `better-near-auth` relayer + gas-key sponsor ·
  `services/registry/fastkv.ts` · `api/src/db/schema.ts` (`nodes`, `stage_deployments`) ·
  `plugins/agent-connect` (policy/grant/hold patterns)
