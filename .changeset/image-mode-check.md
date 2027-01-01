---
"everything-dev": patch
---

`bos check` works in the runtime image: when no authored config exists on disk and the boot identity is in the env (`BOS_ACCOUNT`/`BOS_GATEWAY` — the image smoke's mode), the CLI resolves the published pointer instead of failing with "no config found", the composition leg verifies the published config's remotes, and the pins leg walks the published pointer's own chain at the requested depth (freshness, a checkout-vs-release comparison, does not apply there). The deploy smoke's in-image legs are real gates again.
