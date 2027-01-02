---
"everything-dev": minor
---

`bos session` — one machine-readable session snapshot: project health (the `status` payload), tracked processes (the `ps` entries), and the log tail in a single JSON aggregate, so agents read one command instead of three. `bos ps` and `bos logs` are deprecated in favor of it and will be removed after a deprecation cycle. CLI surface change per plan 134 (the CLI narrows to the agent surface); `start`, `publish`, `smoke`, `lock`, `manifest`, `info`, and `status` keep their verbs — each is load-bearing beyond its leg (production boot, hotfix republish, boot-surface gate, CI drift check, release self-description, and remote tenant health respectively).
