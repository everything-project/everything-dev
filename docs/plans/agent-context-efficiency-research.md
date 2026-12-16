# Agent context-efficiency best practices — research

**Question:** what are the established best practices for minimizing token consumption and
iteration count for coding agents, specifically around repo-level context files
(AGENTS.md/skills/llms.txt), generated type surfaces, and machine-readable discovery files?

**Method:** primary sources only — Anthropic engineering posts and docs, the Agent Skills
spec, llmstxt.org, OpenAI docs/help, Cursor docs, the agents.md standard, and ratstack.sh
as observed practice. Local artifact sizes measured in this repo on 2026-12-16.

---

## Findings

**F1. Find the smallest set of high-signal tokens; treat context as a finite attention budget.**
Anthropic's framing: "good context engineering means finding the smallest possible set of
high-signal tokens," and context rot means recall degrades as tokens accumulate (n² pairwise
attention) — every token competes for a limited budget.
<https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents>

**F2. Write at the "right altitude" and keep the always-loaded file minimal-but-sufficient.**
The Goldilocks zone sits between brittle hardcoded logic and vague high-level guidance;
"minimal does not necessarily mean short" — but start minimal and add instructions only
against observed failure modes.
<https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents>

**F3. Only write down what the agent cannot derive from the repo; keep CLAUDE.md/AGENTS.md
under ~200 lines.** Claude Code's two-question test: "Could it find this by reading the
code? Would it actually go and look? If both are yes, leave it out." The memory guide sets
the budget: "target under 200 lines per CLAUDE.md file. Longer files consume more context
and reduce adherence." What belongs: exact commands (build/test/typecheck/single-test),
misleading code, decisions not in the repo, anything corrected twice.
<https://code.claude.com/docs/en/best-practices> · <https://code.claude.com/docs/en/memory>

**F4. Scope rules by path so they load only when relevant.** `.claude/rules/*.md` with
`paths:` globs load only when the agent reads/edits a matching file; nested CLAUDE.md /
AGENTS.md in subdirectories also load on demand (when a file there is first touched).
Rules without `paths` load every session. Claude Code's own example: API-convention rules
scoped to `src/api/**/*.ts`.
<https://code.claude.com/docs/en/memory#path-specific-rules>

**F5. Progressive disclosure is a measured three-level scheme for skills.** Agent Skills
spec: metadata (~100 tokens: `name` + `description`, loaded for all skills at startup) →
SKILL.md body (< 5,000 tokens recommended, loaded on activation) → resources (`scripts/`,
`references/`, `assets/` — loaded only when required). "Keep your main SKILL.md under 500
lines. Move detailed reference material to separate files," and keep reference files
focused because "smaller files mean less use of context."
<https://agentskills.io/specification>

**F6. The skill `description` is the routing surface — invest in it.** It must state what
the skill does *and when to use it*, with concrete trigger keywords ("Extracts text…
Use when working with PDF documents"), max 1,024 chars. Claude Code appends `when_to_use`
and truncates the combined listing entry at 1,536 characters "to reduce context usage."
A bad description ("Helps with PDFs.") fails selection.
<https://agentskills.io/specification> · <https://code.claude.com/docs/en/skills>

**F7. Once a skill body loads, it is a recurring cost — keep it imperative.** "Once a
skill loads, its content stays in context across turns, so every line is a recurring token
cost. State what to do rather than narrating how or why." Skills are explicitly "lighter
on context than CLAUDE.md" for procedures: only the name+description weigh on unrelated
tasks.
<https://code.claude.com/docs/en/skills#types-of-skill-content> ·
<https://code.claude.com/docs/en/best-practices#put-team-procedures-in-skills>

**F8. Point at canonical examples and reference files instead of copying content.**
"Examples are the pictures worth a thousand words" — curate diverse canonical examples
rather than laundry-listing edge cases (Anthropic). Cursor: "Reference files instead of
copying their contents… Agent reads a referenced file when it needs it" (`@file` mentions
are not inlined); "Avoid duplicating what's already in your codebase — point to canonical
examples." Claude Code's prompt example: "follow the pattern in HotDogWidget.php."
Also: imports in CLAUDE.md do NOT reduce context cost — imported files load together;
only on-demand mechanisms (skills, path rules, nested files) actually save tokens.
<https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents> ·
<https://cursor.com/docs/context/rules> · <https://code.claude.com/docs/en/memory#import-additional-files>

**F9. Keep `llms.txt` a small index; detail lives behind annotated links.** The spec: an
H1, a blockquote summary, H2 sections whose lists are `[name](url): note`; "The file
itself stays small enough to fit in context. The detail lives behind the links, and is
fetched only when needed." Serve markdown versions of pages at the same URL (`page.md`);
test the file "by asking an agent questions about your content, giving it only your
llms.txt as a starting point."
<https://llmstxt.org/>

**F10. Publish per-call byte sizes and a tokens rule of thumb so agents can pick the
cheapest call.** ratstack.sh's llms.txt annotates every tool and index with typical sizes,
a "cheapest call" table per job, the convention "Divide UTF-8 bytes by four to estimate
tokens," and states plainly that `llms-full.txt` (3.3 MB ≈ 821k tokens) is not loadable —
"use search for one question." Markdown beats HTML ~2.6× on the same page (18.3 KB vs
48.6 KB). OpenAI publishes the same rule of thumb: 1 token ≈ 4 characters ≈ ¾ word;
100 tokens ≈ 75 words — and both OpenAI and Anthropic ship free counting endpoints
(`POST /v1/responses/input_tokens`, `/v1/messages/count_tokens`) instead of relying on
estimates.
<https://ratstack.sh/llms.txt> ·
<https://help.openai.com/en/articles/4936856-what-are-tokens-and-how-to-count-them> ·
<https://docs.claude.com/en/docs/build-with-claude/token-counting>

**F11. Discovery surfaces should be searchable with controllable detail, not enumerated.**
Anthropic's MCP advice: a `search_tools` tool with a detail-level parameter (name only /
name+description / full schemas) lets agents load only what the task needs; presenting
tools as a browsable file tree cut one workload from 150,000 to 2,000 tokens (98.7%).
Consolidate overlapping tools (`schedule_event` beats `list_users`+`list_events`+
`create_event`) and namespace by service/resource (`asana_projects_search`).
<https://www.anthropic.com/engineering/code-execution-with-mcp> ·
<https://www.anthropic.com/engineering/writing-tools-for-agents>

**F12. Tool responses: return high-signal fields, offer a concise/detailed format, and
cap size.** Return contextual fields (`name`, `file_type`) over technical ones (`uuid`,
`mime_type`); a `response_format: concise|detailed` enum cut a Slack example to ~⅓ the
tokens; paginate/filter/truncate with sensible defaults (Claude Code caps tool responses
at 25,000 tokens); make error messages actionable ("clearly communicate specific and
actionable improvements, rather than opaque error codes").
<https://www.anthropic.com/engineering/writing-tools-for-agents>

**F13. Keep the stable prefix stable, and structure prompts for caching.** OpenAI: put
reusable instructions first in the `developer` message and examples/reference before
changing input — "This keeps the shared prefix eligible for prompt caching." Claude Code:
`/clear` between unrelated tasks because "a session that's collected three unrelated tasks
re-reads all three on every turn." For repo artifacts this means: instruction files that
byte-churn every session defeat the cache.
<https://platform.openai.com/docs/guides/prompt-engineering> ·
<https://code.claude.com/docs/en/best-practices#keep-cost-and-context-down>

**F14. Use nested instruction files and deterministic enforcement, not bigger prose.**
agents.md (the standard, 60k+ repos): put per-package AGENTS.md in monorepo subpackages —
"the closest one takes precedence"; example content is commands-first. Cursor: keep rules
under 500 lines, split large ones, and avoid "copying entire style guides (use a linter)"
and "documenting every possible command." Claude Code: "If you keep adding emphasis to a
line and Claude still misses it, that's a sign the line belongs in a hook" — prose rules
are non-deterministic; hooks/deny rules/CI are enforcement.
<https://agents.md/> · <https://cursor.com/docs/context/rules> ·
<https://code.claude.com/docs/en/best-practices#deterministic-and-non-deterministic-instructions>

---

## Mapped opportunities

Each finding → the everything.dev artifact it applies to. Current measured state noted
where relevant (byte counts ÷4 = token estimates per F10).

1. **F1/F3 — Child AGENTS.md budget.** The scaffold personalizes child `AGENTS.md`
   from the parent template's skills block (`buildChildAgentsMd` in
   `packages/everything-dev/src/services/scaffold/init.ts`, sync-checked in
   `packages/everything-dev/src/services/scaffold/sync.ts`). Opportunity: enforce a ≤200-line
   budget on the generated file (scaffold test or lint ratchet), and audit its contents
   against the two-question test — repo-derivable facts (ports, file layout) don't belong.
2. **F4/F14 — Path-scoped and nested instruction files.** `INIT_ROOT_PATTERNS` already
   copies `.agents/skills/**` + one root AGENTS.md. Opportunity: emit thin per-workspace
   stubs (`ui/AGENTS.md`, `api/AGENTS.md`, `plugins/<slug>/AGENTS.md`) for UI/auth/api
   conventions, so they load on demand (F4) and the root file stays short (F3). All three
   harnesses researched read nested files with closest-wins semantics.
3. **F5 — SKILL.md body budgets.** Measured: 25 skills across `packages/*/skills/`;
   bodies 70–500 lines with several at the ceiling (`everything-dev/plugin-development`
   500, `ui-integration` 496, `better-near-auth/client` 491, `subaccount` 486). A
   growth ratchet now exists — `pnpm run lint:context` (`scripts/context-budget.mjs`,
   wired into `pnpm run lint`, CI, and lefthook) baselines every owned agent-facing file
   (AGENTS.md, CLAUDE.md, GLOSSARY.md, `ui/public/llms.txt`, `ui/public/skill.md`,
   `docs/agents/*.md`, `packages/*/skills/**/SKILL.md`) in bytes and fails on any growth
   without `--update`; its shrink guidance ("move content to a doc the agent loads on
   demand") is F5 as policy. Remaining opportunity: the ratchet is relative (baselines
   freeze today's size) — add the spec's absolute ceiling (~500 lines / ~5k tokens per
   SKILL.md) as a lint check and split the four at-ceiling skills into `references/`
   files; the router (`ui/public/skill.md`) already promises "its SKILL.md covers the
   common case and routes to its own `references/`," so the split path is established.
4. **F6 — Description quality gate.** Measured: descriptions run 169–598 chars (spec cap
   1,024; listing truncation 1,536) — all inside budget, and each includes "Use when…"
   clauses (F6-conformant). Opportunity: validate at skill-build time (`every-plugin build`
   / Intent registry publish): description present, ≤1,024 chars, contains a use-when
   clause and task keywords. Keep `metadata.sources` (already shipped — file-path
   identifiers, exactly Anthropic's "lightweight identifiers" pattern).
5. **F8 — Examples over prose.** Opportunity: in AGENTS.md and skills, replace convention
   prose with "follow the pattern in `<canonical file>`" pointers (e.g. handler-convention
   prose → point at `plugins/_template/src/index.ts`). Verify `references/` stays one
   level deep (spec rule).
6. **F9/F10 — Annotated llms.txt index.** `ui/public/llms.txt` is 4,131 B ≈ 1,033 tokens —
   small and conformant (H1 + blockquote + H2 sections + annotated links). Opportunity:
   add byte sizes to each link the way ratstack does ("skill.md 9,630 B ≈ 2.4k tokens"),
   plus the v2.1 `Base URL:` line, so agents choose the cheapest fetch; add per-skill sizes
   to the `/skill.md` task table (9,630 B ≈ 2,408 tokens today — within a single-fetch
   budget).
7. **F10/F11 — Extend the catalog_search pattern to docs.** The MCP `catalog_search`
   meta-tool already ships per-tool token estimates and `tools/list` size (ADR 0076;
   described in `buildChildLlmsTxt`) — this is exactly F11's `search_tools` with detail
   levels and F10's per-call sizes. Opportunity: mirror it in the docs API — include byte
   counts in `GET /api/docs` listing so agents can budget before fetching; keep
   `llms-full.txt` out of the default surface (ratstack's 821k-token warning).
8. **F12 — Tool response formats.** Opportunity: for MCP/RPC tools that can return large
   payloads (docs reads, registry lists, composition map), adopt the `response_format:
   concise|detailed` enum and a 25k-token cap with actionable truncation messages
   ("use `limit`/`query` filters") per Anthropic's conventions.
9. **F7/F13 — Stable-prefix discipline.** AGENTS.md personalization is deterministic
   (good for caching), but any agent-facing artifact that embeds timestamps or volatile
   state breaks the shared prefix. Opportunity: keep generated artifacts
   (`composition-map.gen.ts` 15,994 B, `.bos/generated/composition-map.json` 19,056 B —
   both ~4–5k tokens) gitignored (they already are, via `*.gen.*` / `.bos/`) and out of
   instruction files; agents regenerate via `bos types gen` instead of carrying them.
10. **F13/F14 — Composition map as index, types as detail.** The composition map is the
    machine-readable *index* (who owns which route/mount) while `api-types.gen.ts` is the
    *detail*. Opportunity: document in AGENTS.md/skills that agents should consult the
    composition map (or `/composition-map` route) to answer ownership questions instead of
    grepping — the map is the cheap call; full type files are the expensive one. This is
    the same two-tier pattern as llms.txt ↔ llms-full.txt and MEMORY.md ↔ topic files
    (<https://code.claude.com/docs/en/memory#how-it-works>: 200-line/25 KB index + on-demand
    topic files).
11. **F10 — Estimation convention.** ratstack and OpenAI both use ÷4; this repo now
    states and uses it in two places: the ADR 0076 `catalog_search` estimates (4
    chars/token) and `scripts/context-budget.mjs` (`CHARS_PER_TOKEN = 4`, explicitly
    "rat-stack's estimate"; `--list` prints per-file bytes + tokens — a repo-owned version
    of ratstack's size table). Remaining opportunity: surface byte counts in generated
    child artifacts (child llms.txt links, `GET /api/docs` listing) so budgets stay
    comparable across the whole agent surface, not just the parent repo.

---

## Sources

Primary sources (all fetched 2026-12-16):

- <https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents> —
  context rot, smallest high-signal token set, right altitude, just-in-time retrieval,
  progressive disclosure, sub-agent summaries (F1, F2, F8)
- <https://www.anthropic.com/engineering/writing-tools-for-agents> — tool consolidation,
  namespacing, high-signal responses, concise/detailed format, 25k cap, error messages
  (F11, F12)
- <https://www.anthropic.com/engineering/code-execution-with-mcp> — tools-as-code file tree,
  150k→2k token example, `search_tools` detail levels, filter-before-context (F11)
- <https://code.claude.com/docs/en/best-practices> — CLAUDE.md shortness, two-question test,
  path-scoped rules, skills vs CLAUDE.md, hooks for must-happen rules, /clear caching
  hygiene (F3, F7, F13, F14)
- <https://code.claude.com/docs/en/memory> — under-200-lines guidance, imports don't save
  context, `paths:` globs, nested-file on-demand loading, MEMORY.md 200-line/25 KB index,
  HTML comments stripped (F3, F4, F8, F10-map)
- <https://code.claude.com/docs/en/skills> — description+when_to_use 1,536-char listing
  truncation, recurring body cost, `paths` frontmatter, imperative style (F6, F7)
- <https://agentskills.io/specification> — progressive-disclosure token budget
  (~100 / <5,000 / on-demand), 500-line SKILL.md cap, description ≤1,024 chars, one-level
  references (F5, F6, F8)
- <https://llmstxt.org/> — index format, annotated links, detail-behind-links, .md page
  versions, agent-test advice (F9)
- <https://ratstack.sh/llms.txt> — per-call byte sizes, cheapest-call table, bytes÷4
  convention, llms-full.txt ≈ 821k tokens warning, markdown-vs-HTML sizes (F10)
- <https://help.openai.com/en/articles/4936856-what-are-tokens-and-how-to-count-them> —
  1 token ≈ 4 chars ≈ ¾ word, counting endpoints (F10)
- <https://platform.openai.com/docs/guides/prompt-engineering> — developer-message
  structure, caching-friendly stable prefix, few-shot diversity (F13, F2)
- <https://docs.claude.com/en/docs/build-with-claude/token-counting> — count_tokens API,
  estimates-only caveat, tokenizer-shift warning (~30% on newer Claude tokenizers) (F10)
- <https://cursor.com/docs/context/rules> — always/globs/description/@-mention attachment
  matrix, 500-line rule cap, reference-don't-copy, avoid style-guide duplication (F8, F14)
- <https://agents.md/> — nested per-package AGENTS.md, closest-wins, commands-first
  example shape (F14)

Local artifacts measured (this repo, 2026-12-16):

- `ui/public/llms.txt` — 54 lines / 4,131 B (≈1,033 tokens)
- `ui/public/skill.md` — 115 lines / 9,630 B (≈2,408 tokens)
- `packages/*/skills/*/SKILL.md` — 25 skills, bodies 70–500 lines; descriptions 169–598 chars
- `ui/src/lib/composition-map.gen.ts` — 15,994 B; `.bos/generated/composition-map.json` — 19,056 B
- `packages/everything-dev/src/services/scaffold/init.ts` — `buildChildAgentsMd`,
  `buildChildLlmsTxt`, `WORKFLOW_SKILLS_SUMMARY` (child AGENTS.md + llms.txt templates)
- `packages/everything-dev/src/services/scaffold/sync.ts` — child AGENTS.md sync/hash
- `scripts/context-budget.mjs` + `scripts/context-budget.baseline.json` — the
  `lint:context` ratchet (bytes-baselined agent surface, tokens = bytes/4); landed in
  this repo while this research was in progress and adopted as the enforcement mechanism
  behind opportunities 3 and 11
