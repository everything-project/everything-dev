---
"everything-dev": patch
---

`bos check` works in the runtime image and grades the composition the boot actually loads. When no authored config exists on disk and the boot identity is in the env (`BOS_ACCOUNT`/`BOS_GATEWAY` — the image smoke's mode), the CLI resolves the published pointer (softly — a registry hiccup warns instead of killing the boot), the composition leg verifies the published config's remotes, and the pins leg walks the published pointer's own chain at the requested depth with per-file failure detail. Both compat checks (server + UI remotes) now probe each remote's pinned immutable manifest document (#874 generalized) instead of the mutable slot root, so a failed deploy's uploaded-but-unpinned bundles can no longer turn the gate red on bytes the boot never loads.
