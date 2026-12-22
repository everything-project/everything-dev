---
"everything-dev": patch
---

Agent-surface truth pass (#1727, #1728, #1730): the scaffolded child AGENTS.md now prints the real origin map (document :3000 / api :3001 / auth :3002 / raw ui bundle :3003) and carries the five-command loop with `bos check` as the post-change gate; skill.md gains the fresh-machine intent-load path (`--global`, or `bos init` first — the registry resolves only inside a scaffolded project). The template `.gitignore` drops the deny-by-default `*.md` / `*.css` patterns and their negation lists: disposable notes belong in `.scratch/` (ignored wholesale), and anything an agent writes anywhere else is meant to be committed — `git status` showing it is the contract, not a leak. KEEP-OR-CUT documents the notes-and-records split, and durable records (benchmarks, audit reports, decision logs) commit like any other file.
