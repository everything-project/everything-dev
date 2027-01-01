# Plan 131: The contract is the description — docs, CLI, A2A and types as projections of one authored surface

> **Executor instructions**: This is a direction plan with a scoped first
> deliverable (Phase A). Do not start Phase B or C until the operator accepts
> the Phase A review. On any STOP condition, stop and report — do not
> improvise. When done, update the status row in `docs/plans/README.md`.
>
> **Origin**: operator session, 2027-01-01 — "reduce code and drift … a lot of
> this comes from alignment like openapi … be aggressive on what
> everything.dev / everything-dev is, and its parity".

## Status

- **Priority**: P1 (operator-directed)
- **Effort**: M (Phase A) / L (B, C)
- **Risk**: M — Phase A deletes hand-written docs; Phase C occupies a standard
  well-known path and must be conformant
- **Depends on**: none for Phase A. Phase B's registry legs depend on the
  module-registry line (PRs #1536 / #1824 — see the numbering warning below).
- **Category**: direction + dx
- **Planned at**: HEAD, 2027-01-01

## Why this matters

Every surface that describes the platform is authored by hand, separately:

| Describes | Authored in | Also restated by hand in |
|---|---|---|
| CLI commands, flags | `packages/everything-dev/src/cli/commands/*` (Effect CLI) | `skills/cli-reference/SKILL.md`, `docs/book/14-reference.md`, README Quick Reference |
| API routes | `api/src/contract.ts`, plugin contracts | OpenAPI and MCP are derived; the book's RPC-vs-REST prose is hand-written |
| Agent entry points | host route registrations | `docs/book/14-reference.md`, every child's `llms.txt` / `skill.md` template |
| Environment variables | scattered `process.env` reads in the CLI | README, `docs/agents/deploy-flow.md`, `docs/self-deploy.md` |
| Agent card | `host/src/services/mcp.ts` `buildAgentCard` | nothing — and it does not conform to the A2A spec it claims |

The module-registry direction makes the fix structural: a unit is
`contract → { rpc, layer }`, the build emits `contract.json` plus a typed
`.d.ts`, and the contract hash is the compat pin. Under that model the
**contract is the only authored description**. OpenAPI, MCP, generated types,
the CLI's remote verbs, A2A skills and the reference docs are all projections
of it. A second hand-written copy of any of them is drift by construction.

The parity statement this plan enforces:

- **every-plugin** authors and emits the description (`contract.json`, `.d.ts`).
- **the platform API** composes units and serves them.
- **everything-dev / `bos`** is a thin skin: local build tooling, plus a client
  of the platform over the same contracts any consumer uses.
- **Docs** explain concepts by hand and point at generated reference.

## Current state (evidence)

- No CLI documentation is generated. There is no `docs/cli/`; the reference
  skill and the book tables are maintained by hand.
- `docs:check` (`scripts/docs-link-check.mjs`) checks links only — nothing
  checks that a generated doc is fresh.
- `buildAgentCard` (`host/src/services/mcp.ts:121`) emits `origin`, `url`,
  `transport`, `authentication`, `links`, `catalog`. The A2A v1.0 Agent Card
  requires `name`, `description`, `version`, `supportedInterfaces`,
  `capabilities`, `defaultInputModes`, `defaultOutputModes`, `skills`, and
  flags unknown top-level fields. The card's `url` points at `/api/mcp`,
  which does not speak A2A. No A2A endpoint exists.
- The root `bos.app.ts` composes `proposals`, `votes` and `ai` alongside the
  platform capabilities (`registry`, `composition-map`, `agent-connect`,
  `auth`, `docs`). The API shell's procedures are `ping hosting stages builds
  source rehearsals tenants nodes secrets`.
- `ui/public/llms.txt` and `skill.md` are static templates in
  `packages/everything-dev/src/services/scaffold/child-agent-surfaces.ts`,
  repaired on drift, and mention `/customize`.

**Numbering warning.** PRs #1536 (plugin contract v-next) and #1824 (module
registry) are stacked `DO NOT MERGE` branches. On this branch their ADR numbers
0084/0085 and plan number 126 are taken by unrelated, landed documents
(`0084-composition-verdict`, `0085-sync-fs-carve-out-end-state`,
`126-oci-artifacts-spike`). None of `every-plugin/standalone`,
`contractJsonOf` or `dist/module/` exists in this tree. Treat those PRs as the
recorded direction, not as landed code; they need a rebase and renumber before
any phase here can depend on them.

## The model

```
authored once                     projected (never hand-written)
─────────────────────────────     ─────────────────────────────────────────────
unit contract (oRPC/Zod)    ───▶  OpenAPI · MCP tools · typed .d.ts
  + declared errors                 A2A skills · per-unit reference page
bos command tree            ───▶  --help · CLI reference · skill
host route registrations    ───▶  agent entry points
env registry                ───▶  env reference · .env.example
docs frontmatter + list     ───▶  llms.txt
```

Rule for every paragraph in the docs: **if it enumerates something (commands,
flags, paths, env names, files), generate it or point at it. If it explains
why, keep it.**

Trust order, stated once in the book: runtime state → generated artifacts → prose.

## Scope

**In**

- Phase A (docs generation, no dependency on the registry line)
- Phase B (the CLI's remote half over contracts; lands with the registry legs)
- Phase C (A2A, scoped to the platform's own operations)

**Out**

- Signing the agent card and the extended card (optional in the spec).
- A2A streaming and the interface `tenant` field (recorded as follow-ups).
- Moving `proposals`, `votes`, `ai` out of the root app — its own change; see
  "Related".
- Any `/connect` or `/customize` content in generated surfaces. They are human
  UI and stay out of every agent-facing artifact.
- Generating conceptual chapters, ADRs or the Effect pattern docs.

## Phase A — generate the inventories

1. **CLI reference.** `bos docs generate` walks `bosCommands()` and emits
   `docs/cli.md` and `skills/cli-reference/SKILL.md`. `docs:check` gains a
   freshness leg: regenerate, diff, fail on change.
2. **Shrink the hand-written CLI prose.** `14-reference.md` keeps the task
   grouping (editorial) and drops descriptions and flags. The README Quick
   Reference keeps one "start here" block and points at `docs/cli.md`.
3. **Env registry.** One `env-registry.ts` in `packages/everything-dev`
   (name, description, default, readers). Code reads through it; the docs
   generate an env reference; `.env.example` is generated from it. A test
   fails on an unregistered `BOS_*` read.
4. **`llms.txt`.** Generated at build from docs frontmatter and one curated
   list (which pages, grouped how — the only hand-maintained input). H1, a
   blockquote, described links; no `llms-full.txt`. Links are checked.
   The child template follows the same generator.
5. **Book changes.** Ch. 01 gains "derived surfaces" (the diagram above) and
   the trust order. Ch. 04/05 teach that a contract description is
   documentation on every plane. Ch. 10 folds doc freshness in with
   `lock --check` and `verify` as drift gates. `14-reference.md` loses the
   agent entry-point table (Phase C replaces it with the card and descriptor).

Verification: `pnpm run docs:check`, `pnpm --filter everything-dev run test:vital`,
`pnpm run typecheck`, `pnpm run lint`.

## Phase B — CLI parity over contracts

Lands with the module-registry legs (`contract.json`, the generated package).

1. The CLI's remote verbs (`publish`, `deploy`, `login`, `secrets`, `stages`)
   call the platform through the typed contract client. A verb's flags derive
   from the procedure's input schema; no hand-copied types.
2. `contract.json` becomes the input to a **per-unit reference generator**:
   procedures, inputs, declared errors, with one page per unit. This is the
   doc primitive that later also feeds A2A skills.
3. `bos types gen` is superseded by the generated `@registry/*` package for
   remote units (per the registry plan); local units keep reading
   `src/contract.ts`.
4. Contracts declare their errors (`.errors({...})`), ratcheted per ADR 0077.
   Without this, the reference pages and typed errors degrade to strings.

Parity test: for every procedure the CLI calls, the CLI's input type is the
contract's input type — enforced by typecheck, not by review.

## Phase C — A2A, conformant and scoped

Purpose (operator decision): the A2A agent is a **remote for the platform's
own operations**. No model behind it. It is not "bos" — the local half of the
CLI (`dev`, `build`, `typecheck`, `db`, `upgrade`) is never reachable over A2A.

1. **Endpoint.** `POST /a2a/v1`, JSON-RPC binding, protocol `1.0`.
   `message/send` names a procedure and carries JSON input; the reply is a
   completed task with one text artifact. Unimplemented methods return the
   spec's errors (`UnsupportedOperationError`, and the rest per the error
   reference).
2. **Scope = an explicit allowlist** of the API shell's procedures (deploy and
   operations: `stages`, `builds`, `hosting`, `rehearsals`, `source`,
   `tenants`, `nodes`). `ai`, `proposals`, `votes`, `agent-connect` and auth
   management routes are never callable. A unit added to the root app later is
   not A2A-callable by default.
3. **Card.** `buildAgentCard` emits only v1.0 fields: `name`, `description`,
   `version` from app config and release; `supportedInterfaces` (one entry);
   `capabilities` all `false`; modes `text/plain`; `skills` derived from the
   allowlisted procedures, one per group; `securitySchemes` with
   `apiKeySecurityScheme` (`location: "header"`, `name: "x-api-key"`) and a
   matching `securityRequirements`; `documentationUrl`, `provider`. The
   `links`, `catalog` and `authentication` blocks are deleted — catalog size
   and skill links stay in the MCP descriptor only.
4. **Auth.** The same session or `x-api-key` gate as every API surface.
5. **Validation.** The rules in the A2A agent-card implementation guide
   (required fields, non-empty arrays, v0.3 leftovers, scheme references) are
   ported into a host test that runs against the emitted card.
6. **Caching.** `Cache-Control` and an `ETag` on the card route.
7. **Docs.** `AGENTS.md`'s surface table and the book reference the card and
   endpoint in one line each. No enumeration of procedures in prose.

Source of truth for the card shape: the `a2aproject/A2A` specification at
v1.0. agent2agent.info is a community guide whose shape matches it.

## Related (separate changes)

- **Slim the root app**: remove `proposals`, `votes`, `ai` from `bos.app.ts`
  and `bos init` each into its own app. Check UI routes and docs that depend
  on them first. Doing this before Phase C makes "the composed units" a
  natural scope boundary instead of an allowlist.

## Open decisions

1. **`secrets` over A2A** — in the allowlist or not? Default in this plan:
   out, until decided.
2. **Where the generated env reference and `docs/cli.md` are published** —
  the docs plugin serves `docs/` today; generated files either live there or
  under `docs/generated/`.

## Done criteria

- Phase A: `docs/cli.md`, the CLI skill, the env reference, `.env.example`
  and `llms.txt` are generated; editing one by hand fails `docs:check`; the
  hand-written CLI inventory is gone from the book and README.
- Phase B: the CLI's remote verbs typecheck against contract input types; a
  changed contract fails the CLI's typecheck.
- Phase C: the card passes the ported lint test; an A2A client can complete
  `message/send` for an allowlisted procedure; an out-of-scope procedure is
  refused; `/.well-known/agent-card.json` contains no non-spec top-level field.

## STOP conditions

- Phase B: the registry line has not been rebased and renumbered.
- Phase C: the card cannot be made conformant without a field the spec does
  not allow — stop rather than shipping an unknown field.
- Phase C: an allowlisted procedure would let a caller act as another
  tenant or account.
- Any generated file needs a hand edit to be correct: fix the generator.
