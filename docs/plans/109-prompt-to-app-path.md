# Plan 109: The prompt→app path — agent-entry slimming, custody-first publish, and the AFK loop

> **Executor instructions**: five workstreams. WS1–WS3 are builds; WS4's
> deliverable is a design document and WS5's is a measurement — neither
> implements product code. Run every verification command. If a STOP condition
> fires, stop and report. When done, update this plan's status row in
> `docs/plans/README.md` — unless the dispatcher maintains the index.
>
> **Drift check (run first)**:
> `git diff --stat f2d58245..HEAD -- AGENTS.md packages/everything-dev/src/services/scaffold/init.ts packages/everything-dev/src/services/deploy/preflight.ts .github/workflows/check-skills.yml`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1 (WS1–WS3), P2 (WS4–WS5)
- **Effort**: WS1 S · WS2 M · WS3 S (after 088 phase 1) · WS4 L-coarse design · WS5 M
- **Risk**: LOW (WS1–WS2 are additive/config), MED (WS3 touches preflight
  failure paths; WS4 is money-adjacent design)
- **Depends on**: plan
  [088](./088-headless-custody.md) phase 1 ([#1287](https://github.com/everything-project/everything-dev/issues/1287))
  for WS3; WS1+WS2 merged for WS5's arm B
- **Category**: direction (dx)
- **Sibling**: plan
  [108](./108-byo-agent.md) — the same prompt→app journey from the opposite
  side. 108 owns the journey and its economics (front door, stage plane,
  funding); this plan owns the agent's entry context and its measurement.
  WS3 executes the custody leg of 108's phase 3 (the same ticket,
  [#1287](https://github.com/everything-project/everything-dev/issues/1287));
  WS4's design feeds 108's funding decisions
  ([#1464](https://github.com/everything-project/everything-dev/issues/1464),
  [#1252](https://github.com/everything-project/everything-dev/issues/1252)) —
  one sponsor model, not two.
- **Planned at**: commit `f2d58245`, 2026-12-10
- **Issues**: [#1452](https://github.com/everything-project/everything-dev/issues/1452) (WS1) ·
  [#1453](https://github.com/everything-project/everything-dev/issues/1453) (WS2) ·
  [#1454](https://github.com/everything-project/everything-dev/issues/1454) (WS3) ·
  [#1455](https://github.com/everything-project/everything-dev/issues/1455) (WS4) ·
  [#1456](https://github.com/everything-project/everything-dev/issues/1456) (WS5)
- **Origin**: the Freehand harness audit (arXiv:2612.02442) against this repo,
  2026-12-09, and the prompt→app design discussion of 2026-12-10.

## Why this matters

An agent that takes a prompt and ships an app is the platform's north star
(plan 080's tenant loop). Today that agent starts roughly 14–16K tokens down in
framework-maintenance guidance, hauls a 75-entry task table into every session
(parent *and* every scaffolded child), and halts at publish identity because
custody's env path is unbuilt. The audit that produced this plan measured the
mechanism the Freehand paper (arXiv:2612.02442) priced: context-resident
prescription cost frontier models accuracy and 53–68% extra cost in controlled
ablation, while lower-tier models still benefit from it (crutch-to-cage). This
plan acts on the controllable half: the push-context goes, the gates stay, the
AFK loop closes on custody, and the whole thing is measured rather than assumed.

## Current state

- Root `AGENTS.md`: 1,125 lines / 10,683 words; the TanStack Intent block is
  75 entries / 3,393 words (measured 2026-12-10). It instructs "before editing
  files, run the matching guidance command" — push delivery of what upstream
  now ships as pull.
- Children inherit the block verbatim: `extractSkillsBlock` +
  `personalizeAgentsMd` (`packages/everything-dev/src/services/scaffold/init.ts:1932`).
  The generated child instructions carry Railway variable tables and near-cli
  setup (`buildChildAgentsInstructions`, `init.ts:1638-1707`), and the child
  `llms.txt` "Source" line routes agents back into the framework repo
  (`buildChildLlmsTxt`, `init.ts:2010`).
- Deploy preflight resolves `PublishMode = "session" | "key" | "custody"`
  (`packages/everything-dev/src/services/deploy/preflight.ts:47`) with
  per-arm guards and `checkCustodyBalance`; the custody guard reads only the
  session file (`preflight.ts:348`). `BOS_CUSTODY_API_KEY` has **zero matches**
  in `src/` — plan 088 (env ingestion) is pending, [#1287](https://github.com/everything-project/everything-dev/issues/1287).
- TanStack Intent upstream (`v0/latest`): `intent install` writes lightweight
  managed guidance by default (`--map` is opt-in), `intent list` scans
  installed dependencies without executing package code, `intent load` fetches
  on demand, `intent hooks install` adds session catalogs/edit gates for
  Claude Code and Codex. `intent stale`/`validate` are unchanged — this repo's
  skills CI is already current there.

## The inform-don't-manage invariant (applies to every workstream)

The framework is the **environment**: places (`.scratch/`, ledgers), gates
(CI, preflight), conventions (skills), credentials and budgets (custody
wallets). It never operates the **loop**: nothing that injects context between
turns, summarizes or prunes history, schedules work, posts reminders, or
auto-loads state into a next session. `.scratch/<app>/` is valid only because
nothing reads it automatically and the habit is informed once, inside a pulled
skill. Cross-session resume is the agent *choosing* to read its own notes. If
continuity machinery is ever wanted, it is a harness feature — not ours.

## WS1 — Upgrade the Intent integration to the pull model (#1452)

`intent install` (no `--map`) rewrites the managed block in the parent;
propagate the same lightweight block to the child template. Skills content
does not move; only the discovery surface changes. Skills CI
(`check-skills.yml`) already runs the current `intent stale`/`validate` and
stays untouched. Record before/after block word counts.

## WS2 — Entry routing, the one-page child contract, `.scratch/` (#1453)

A ≤5-line routing header atop the parent AGENTS.md sends app builders to
`bos init`; the child template AGENTS.md becomes a ≤150-line contract
(invariants, quick commands, ordered skills); child `llms.txt`/`skill.md`
source lines point at the child, not the framework repo; `.scratch/` joins the
child gitignore template; the entry skill gains the single checkpoint line.
The child keeps its project facts — ports, databases, invariants — which are
non-derivable knowledge no frontier model gets for free.

## WS3 — Custody-first headless publish (#1454, after 088 phase 1)

> **Amended 2026-12-22**: 088 phase 1 is superseded
> ([125](./125-deployment-economy-spike.md) §9.1) — the headless credential
> is the scoped publish delegate, not env-var `wk_` credentials; when this
> workstream executes, the recipe line below flips to "scoped delegate
> recommended for agents".

With 088's env ingestion landed: a stage-zero preflight gate fails loud with
all three publish recipes (custody env recommended for agents) when no
identity resolves; the entry skill carries the canonical prompt→URL recipe
(custody env → `bos init` → build → `bos deploy` → smoke verdict → URL);
docs mark custody-first for agents, interactive login for humans. This is the
gate/recipe half of plan
[108](./108-byo-agent.md) phase 3's custody-env work — same ticket
([#1287](https://github.com/everything-project/everything-dev/issues/1287)),
same landing order.

## WS4 — Auto-funded custody (design spike, #1455)

Design-only: a platform balance that tops up the custody wallet automatically
when the preflight probe or the 402 reports `wallet_underfunded`. The design
must answer the OutLayer upstream surface first (088's STOP pattern: funding
is upstream's primitive), the ledger's ownership, user-owned caps (never
unlimited; ADR 0017's per-user funding caps are the in-repo precedent), and a
funding permission distinct from the `wk_` key (extending 086's
`custody: ["read"]` vocabulary). Deliverable:
`docs/plans/109-auto-funded-custody-design.md` + a `Status: Proposed` ADR.
This design and plan [108](./108-byo-agent.md)'s funding tickets
([#1464](https://github.com/everything-project/everything-dev/issues/1464)
stage-machine subsidy,
[#1252](https://github.com/everything-project/everything-dev/issues/1252)
sponsor ADR) must settle on one sponsor model — cite them, don't fork them.

## WS5 — Measure it: the context A/B (#1456, after WS1+WS2)

5–10 canonical build prompts, two entry-context arms, N≥2 rounds, scored on
deploy success + turns + tokens + wall clock (guarantee-ledger tiers). The
verdict row lands on this plan; every future thin-or-restore decision about
AGENTS.md/skills cites these numbers, not the paper and not opinion.

## Execution order

1. WS1 and WS2 are independent — either order, or parallel.
2. WS3 follows 088 phase 1 ([#1287](https://github.com/everything-project/everything-dev/issues/1287)).
3. WS4 is independent of all builds; its ADR gates any future funding build.
4. WS5 last — it measures WS1+WS2 and re-baselines whatever 088/WS3 changed
   about the deploy leg.

## Out of scope (do NOT, even though they look related)

- **No app-lifecycle MCP tools.** The shell + `bos` CLI is the build
  interface; MCP stays the talk-to-the-app surface for agents that cannot
  clone. Wrapped build workflows re-specialize what a general primitive
  already does.
- **No loop machinery.** Injection, summarization, reminders, memory tools,
  auto-resume — see the invariant above.
- **No deletion of project facts** from parent or child AGENTS.md (PGlite
  rules, port blocks, toolchain lockstep, the one-committed-artifact rule —
  non-derivable, and Freehand's own repo keeps the same class of file).
- **No plugin removal from the root.** Routing fixes the app path; root
  thinning is a framework-dev concern with its own cost/benefit.
- **No auto-funding implementation.** WS4 is design; the rails are upstream's.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Docs gate | `pnpm run docs:check` | exit 0 |
| Framework tests | `pnpm --filter everything-dev test` | all pass |
| Typecheck + lint | `pnpm run typecheck && pnpm run lint` | exit 0 |
| Scaffold smoke | `bos init` into a temp dir (see 067) | child born green |

## STOP conditions

- `intent install` produces a block the skills CI rejects → stop; reconcile
  with upstream's maintainer flow instead of hand-editing the managed block.
- WS3's gate would change failure messages pinned by tests outside
  `packages/everything-dev` → list them before editing.
- WS4: any temptation to implement the ledger or top-up → stop; the
  deliverable is the document.
- WS5: if arm B cannot be isolated from arm A (context bleeds between arms),
  the measurement is void → stop and report.

## Maintenance note

WS1's lightweight block changes what every future child inherits — plan 067's
born-green matrix should re-check scaffold quality after it lands. WS5's
verdict row becomes the citation standard for any later prescription change
(including the idea of a "prescription budget" ratchet on AGENTS.md lines,
symmetric with `lint:comments` — do not build it before WS5's numbers exist).
