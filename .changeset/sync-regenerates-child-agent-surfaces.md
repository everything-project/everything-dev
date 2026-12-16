---
"everything-dev": minor
---

`bos upgrade` now repairs the agent surfaces of children created before the agent-entry routing change: sync regenerates `ui/public/llms.txt` and `ui/public/skill.md` when the on-disk copy still routes agents into the framework repo (the pre-#1489 `## Source` lines), rewriting them from the authored config — title = composition title ?? account, repository from `bos.app.ts` — with the same builders init writes, so a pre-existing child's served agent entry points point at its own AGENTS.md and `.agents/skills/` instead of the framework's. The framework repo URL in an on-disk surface is the drift signal, and it never survives regeneration: an authored `repository` equal to the framework repo personalizes surfaces with the repository-less clone line instead (the same judgment `bos init` already applies to `package.json`), so the repair converges rather than re-bleeding on every upgrade.
