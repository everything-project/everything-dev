---
"everything-dev": patch
---

`bos check` grows a `--depth <pointer|entries|files>` flag for the pins leg — the retired `bos verify`'s depth walk returns. `pointer` (default) keeps today's behavior; `entries` SRI-verifies every pinned entry document; `files` hashes every bundle file they name. The deploy smoke's pins leg walks at `entries` depth, restoring the full pin→bytes proof in the boot gate.
