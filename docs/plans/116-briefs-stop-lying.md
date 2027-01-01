# Plan 116: The briefs stop lying — the generated child, the served brief, and the entry skill match reality

> Superseded 2026-12-31 by the one credential story (#1840): `bos login` → scoped publish delegate → sponsored gas; the credential flags described below are removed.

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md` — unless a reviewer dispatched you and told you
> they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat d3932d21..HEAD -- packages/everything-dev/src/services/scaffold/init.ts packages/everything-dev/src/ui/host-surface.tsx ui/src/lib/agent-handoff.ts ui/public/skill.md .agents/skills/everything-dev-app/SKILL.md packages/everything-dev/skills/cli-reference/SKILL.md packages/everything-dev/package.json`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW (text + generators + one package-export addition)
- **Depends on**: none
- **Category**: bug / dx
- **Planned at**: commit `d3932d21`, 2026-12-15
- **Issues**: [#1594](https://github.com/everything-project/everything-dev/issues/1594) ·
  [#1596](https://github.com/everything-project/everything-dev/issues/1596) ·
  [#1595](https://github.com/everything-project/everything-dev/issues/1595) ·
  [#1593](https://github.com/everything-project/everything-dev/issues/1593)
- **Origin**: the 2026-12-15 journey audit (findings P1–P4, DEBT-01). Six
  surfaces hand agents prompts/commands; five concrete wrong instructions ship
  today.

## Why this matters

Agents build apps on this platform by following its briefs. Today the briefs
fail them in five concrete places: the first quick command in every fresh
child doesn't exist; the served brief and every copied prompt name MCP
endpoints where MCP is not mounted; the entry skill teaches a command the CLI
retired; the generated child skill.md inverts the platform's process/
security model; and the share-link step of the journey (`bos stage deploy`)
plus the custody identity path appear in no brief at all. Each is small; the
compound effect is an agent whose first connect, first command, and mental
model are all wrong on day one.

## Current state

- **P1 — the missing setup script.**
  `packages/everything-dev/src/services/scaffold/init.ts:1656` emits:

  ```
  pnpm run setup    # Fresh clone: install + prepare + generated types + a fast verify
  ```

  as the first entry under "## Quick commands". The child's root
  `package.json` comes from `buildChildRootScripts()` (`init.ts:602-617`),
  which contains `dev`, `dev:proxy`, `build`, `deploy`, `publish`, `start`,
  `typecheck`, `lint`, `lint:fix`, `format`, `format:check`, `types:gen`,
  `bos` (+ conditional `test`/`db` scripts) — **no `setup`**.
  `getParentOnlyScriptKeys()` (`init.ts:565-582`) deliberately filters
  parent-only scripts; nothing re-adds one. First command in every fresh
  child fails with `missing script: setup`.
- **P2 — dead MCP endpoints.**
  `ui/public/skill.md:72` facts table: `MCP endpoint | POST http://localhost:3001/api/mcp`.
  MCP is mounted only in the **host** (`host/src/services/mcp.ts:92` —
  `app.all("/api/mcp", ...)`); `api/src` has none. Port allocation: host =
  base port (default 3000, `packages/everything-dev/src/contract.ts:719` —
  `DEFAULT_HOST_PORT`), api = N+1, ui = N+3. Meanwhile
  `ui/src/lib/agent-handoff.ts:5-10`:

  ```ts
  export function runtimeOrigin(runtimeConfig?: RuntimeOriginSource | null): string {
    const hostUrl = runtimeConfig?.hostUrl;
    if (hostUrl) return hostUrl.replace(/\/+$/, "");
    if (typeof window !== "undefined") return window.location.origin;
    return "";
  }
  ```

  falls back to the page origin (3003 in dev — no `/api/*` there either).
  Every prompt embeds `${origin}/api/mcp`.
- **DEBT-01 — the duplicate prompt.**
  `packages/everything-dev/src/ui/host-surface.tsx:28-34` hand-copies the
  connector prompt's lines 1 and 3 verbatim from
  `ui/src/lib/agent-handoff.ts:12-18` (`agentConnectorPrompt`):

  ```ts
  function pageHandoffPrompt(origin: string, pathname: string): string {
    return [
      `Read ${origin}/llms.txt and connect to ${origin}/api/mcp.`,
      `The current page is ${origin}${pathname}. Help me understand and customize it.`,
      "Use bos login when needed; ask before publishing or spending.",
    ].join("\n");
  }
  ```

  Two definitions across two packages. `ui/src/app.ts:58-68` already imports
  from `everything-dev/ui/*` subpaths — that's the established pattern for
  framework→ui sharing.
- **P3 — the retired command, the wrong model, the runner soup.**
  `.agents/skills/everything-dev-app/SKILL.md:36`: "reconciled from the
  parent template by `bos sync`/`bos upgrade`" — `bos sync` was retired
  (#541); the CLI registry has no `sync` command. The generated child
  skill.md (`init.ts:1831`): "Remotes in `bos.app.ts` are **not hosted
  APIs** … **Everything runs in the same host process.**" — the parent
  AGENTS.md states the opposite ("remotes run in separate processes"), and
  `bos dev` spawns separate processes per unit. `init.ts:1819`: the child
  skill.md intent line is `npx @tanstack/intent@latest load everything-dev`
  (bare package, no `#<skill>`), while `ui/src/routes/_public/skill.tsx:172`
  uses `npx @tanstack/intent@latest load ${task.pkg}#${task.skill}` and the
  entry skill uses `pnpm dlx @tanstack/intent@latest load everything-dev#...`.
- **P4 — the share-link step is undocumented.**
  `grep -rn "stage deploy"` across `packages/*/skills/`, `.agents/skills/`,
  `ui/src`, `ui/public/`, and the scaffold generators returns zero hits. The
  CLI ships the family (`packages/everything-dev/src/contract.ts:2663-2693`:
  deploy/status/list/stop/destroy). `packages/everything-dev/skills/cli-reference/SKILL.md`
  has "## The loop — five commands" then `### \`bos dev\``-style sections;
  no `stage` sections. `bos login --custody` appears only in cli-reference
  (lines 270, 275), never in a journey skill.
- Test homes: `packages/everything-dev/tests/unit/scaffold-root.test.ts` and
  the `init-*.test.ts` family exist for generator pins; ui has vitest unit
  tests (e.g. `ui/src/components/layout/use-switch-organization.test.ts`).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Framework unit tests | `pnpm --filter everything-dev test:unit` | all pass |
| UI unit tests | `pnpm --filter ui test` | all pass |
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Docs gate | `pnpm run docs:check` | exit 0 |
| Scaffold structure | `pnpm --filter everything-dev test:structure` | all pass |

## Scope

**In scope** (the only files you should modify):
- `packages/everything-dev/src/services/scaffold/init.ts`
- `packages/everything-dev/src/ui/host-surface.tsx`
- `packages/everything-dev/src/ui/agent-handoff.ts` (create)
- `packages/everything-dev/package.json` (one export-map entry)
- `ui/src/lib/agent-handoff.ts`
- `ui/public/skill.md`
- `.agents/skills/everything-dev-app/SKILL.md`
- `packages/everything-dev/skills/cli-reference/SKILL.md`
- `packages/everything-dev/tests/unit/` (generator pin tests)
- `ui/src/lib/agent-handoff.test.ts` (create)

**Out of scope** (do NOT touch):
- The `/start` route and the deeplink chips — that is #1462's surface; this
  plan only single-sources the builders #1462 will consume.
- The UI dev server proxying `/api` — bigger change, deliberate deferral.
- Any CLI behavior — text and generators only.

## Git workflow

- Branch: `plan/116-briefs-stop-lying`
- Commit per step; conventional commits, e.g.
  `fix(everything-dev): the generated child ships a setup script its AGENTS.md promises`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: The child gets a real setup script

In `buildChildRootScripts()` add:

```ts
setup: "pnpm install && pnpm run types:gen && pnpm run typecheck",
```

(the child's honest fresh-clone sequence — the parent's `setup` runs a
toolchain script the child doesn't have). Keep the AGENTS.md line at
`init.ts:1656` but align its comment wording if needed. Then add the drift
guard: extend `tests/unit/scaffold-root.test.ts` (pattern: the existing
generator assertions in that file) with a test that generates the child
AGENTS.md and asserts every leading command token of the "Quick commands"
block (`pnpm run <name>` / `bos <cmd>`) exists in the generated
`package.json` scripts or the CLI command registry.

**Verify**: `pnpm --filter everything-dev test:unit -- scaffold-root` → new
pin passes; deliberately break one line to see it fail, then restore.

### Step 2: Single-source the prompt builders in the framework package

Create `packages/everything-dev/src/ui/agent-handoff.ts` exporting:
`SAFETY_LINE` (the "Use bos login when needed; ask before publishing or
spending." string), `buildAgentPrompt({ origin, mcpEndpoint, page })`
returning the three-line prompt (entry line, optional page line, safety
line), and `resolveMcpOrigin(runtimeConfig)` implementing P2's precedence:
`runtimeConfig?.hostUrl` → else `http://localhost:3000` when
`runtimeConfig?.env === "development"` → else the page origin. Port 3000 must
come from the same constant the CLI uses (`DEFAULT_HOST_PORT`,
`packages/everything-dev/src/contract.ts:719`) — import or redeclare with a
comment binding them. `host-surface.tsx`'s `pageHandoffPrompt` becomes a
thin call; delete its inline literals. Add the export-map entry in
`packages/everything-dev/package.json` mirroring the existing `./ui/i18n`
entry shape (`./ui/agent-handoff`), then rewrite
`ui/src/lib/agent-handoff.ts` to re-export from
`everything-dev/ui/agent-handoff` (keeping its existing public function
names so no import sites change) and have `agentConnectorPrompt` compose from
`buildAgentPrompt` + `resolveMcpOrigin`.

**Verify**: `pnpm run typecheck` → exit 0; `pnpm --filter ui test` → all pass.

### Step 3: Unit-test the origin resolution

Create `ui/src/lib/agent-handoff.test.ts` (pattern:
`ui/src/components/layout/use-switch-organization.test.ts` for setup shape):
(a) `hostUrl` set → MCP origin is the hostUrl, trimmed of trailing slashes;
(b) dev env, no hostUrl → `http://localhost:3000`; (c) no hostUrl,
non-dev → page origin. Assert the composed prompt embeds the resolved origin
in its `/api/mcp` line and the safety line verbatim.

**Verify**: `pnpm --filter ui test` → passes.

### Step 4: The served brief's facts table tells the truth

In `ui/public/skill.md` line 72, change the MCP row's local value to
`POST http://localhost:3000/api/mcp` with the note "(the host process — base
port, not the API child)". While in the file, add a `stage` row near the
loop/advanced commands: `bos stage deploy <name>` — boot this composition on
a Fly Machine and get a share link (P4's served-surface piece).

**Verify**: `pnpm run docs:check` → exit 0. `grep -n "3001/api/mcp" ui/public/skill.md`
→ no matches.

### Step 5: The entry skill and cli-reference teach the real journey

- `.agents/skills/everything-dev-app/SKILL.md:36`: replace "by
  `bos sync`/`bos upgrade`" with "by `bos upgrade`".
- Same file, Ship step: add one line — "share link before promoting:
  `bos stage deploy <name>` (Fly Machines; needs `FLY_API_TOKEN`); deploy
  identity: `bos login --custody` (machine identity) or `bos login` (human)".
- `packages/everything-dev/skills/cli-reference/SKILL.md`: add a
  "## Stages — share links" section with `### \`bos stage deploy\`` plus
  one-liners for `status`/`list`/`stop`/`destroy`, following the file's
  existing section format (frontmatter `sources` line should gain
  `packages/everything-dev/src/services/hosting/fly.ts`). Facts to state:
  `FLY_API_TOKEN` env requirement, URL shape
  `https://bos-<stage>-<hash>.fly.dev`, `--data neon|pglite`.

**Verify**: `grep -rn "bos sync" .agents/skills packages/*/skills` → no
matches. `grep -n "stage deploy" packages/everything-dev/skills/cli-reference/SKILL.md`
→ hits. `pnpm run docs:check` → exit 0.

### Step 6: The child skill.md's note and intent line match reality

In `init.ts:1831`, replace the architecture note with the two-process truth,
matching the parent AGENTS.md's security sentence:

> Remotes in `bos.app.ts` are code bundles loaded via Module Federation — the
> host serves the UI and the API process composes the API plugins
> in-process. In `bos dev` each unit runs in its own child process; remotes
> never share a process with your database secrets.

In `init.ts:1819`, change the intent line to the `#`-form with one runner
spelling (`pnpm dlx @tanstack/intent@latest load everything-dev#<skill>` —
pick the skill id dynamically if the surrounding template already lists one,
else keep a `<skill>` placeholder pointing at `pnpm exec intent list` for
discovery), matching `skill.tsx:172`'s form.

**Verify**: `pnpm --filter everything-dev test:unit` → all pass; if any
snapshot/golden test pins the old skill.md text, update it **only** to the
new wording and note it.

### Step 7: The rot guard

Extend the step-1 pin test (or add a sibling): assert `"bos sync"` appears in
no shipped skill or generated template
(`.agents/skills/**`, `packages/*/skills/**`), and assert the generated child
AGENTS.md + skill.md contain no command absent from the CLI registry
(`packages/everything-dev/src/contract.ts` command paths).

**Verify**: `pnpm --filter everything-dev test:unit` → all pass.

## Test plan

- `scaffold-root.test.ts`: setup-script presence, quick-command drift guard,
  retired-command grep guard, generated-note wording pin.
- `ui/src/lib/agent-handoff.test.ts`: origin precedence, prompt composition.
- Verification: the Commands table, all green.

## Done criteria

- [ ] Fresh child: `pnpm run setup` is a real script; the drift guard fails
      if generators diverge again
- [ ] `grep -rn "bos sync" .agents/skills packages/*/skills` → no matches
- [ ] `grep -n "3001/api/mcp" ui/public/skill.md` → no matches; the row names
      the host port
- [ ] The child skill.md's architecture note matches the parent AGENTS.md's
      process model; the intent line uses the `#` form
- [ ] cli-reference covers the `stage` family; the entry skill names the
      share-link command and both identity paths
- [ ] One source of the connector prompt: `grep -c "Read .*llms.txt" packages/everything-dev/src/ui/host-surface.tsx`
      → 0 (it calls the builder)
- [ ] `pnpm --filter everything-dev test:unit && pnpm --filter ui test &&
      pnpm run typecheck && pnpm run lint && pnpm run docs:check` all exit 0
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- The export-map entry for `./ui/agent-handoff` fails to resolve from the ui
  workspace after a build (`pnpm run build everything-dev` + import probe) —
  stop and report; the export map may require a build-config entry this plan
  didn't foresee.
- Any golden/snapshot test pins the old child skill.md or AGENTS.md text
  extensively (>2 files needing rewording) — stop and list them.
- `resolveMcpOrigin`'s dev fallback would be wrong for a stack pinned to a
  non-default base port — if `runtimeConfig` carries no host/port the
  fallback can read, stop and report; do not guess ports beyond 3000.

## Maintenance notes

- `buildAgentPrompt`/`resolveMcpOrigin` are exactly what #1462's `/start`
  constant should compose — when that lands, delete any remaining
  `agentConnectorPrompt` callers in favor of the shared builder.
- The UI-dev `/api` proxy is the fuller fix for P2's dev case; if it lands,
  the dev fallback in `resolveMcpOrigin` should switch to the page origin.
- cli-reference's frontmatter `sources` feed the skills CI (`check-skills.yml`
  runs `intent stale`/`validate`) — keep it accurate when adding sections.
