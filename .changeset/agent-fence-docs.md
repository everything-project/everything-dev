---
"everything-dev": patch
---

The agent fence tightens (ADR 0077): the `plugin-development` skill moves its failure-mode triage table to `references/failures.md` to hold the Agent Skills spec's 500-line body ceiling, and the `talk-to-the-app` skill carries the `catalog_search` budget guidance. New agent-facing reference docs ship under `docs/agents/` (patterns, troubleshooting, the Effect + TS 7 toolchain, the release train, security operations, the fence) — synced to children by the existing `docs/agents/**` glob — with AGENTS.md keeping pointers instead of restating them.
