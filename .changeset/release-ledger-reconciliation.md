---
"everything-dev": patch
---

The release train reconciles every release surface against the version record (ADR 0078). The release delta now covers the canonical release tag and the starter-lock assets alongside npm and the platform pointer (`publishOwed` gates the publish leg), so a train that died after publishing — e.g. the 2026-12-17 rc.50 run, where npm's metadata CDN lagged the just-published versions past the starter-lock installs — converges on re-dispatch instead of stranding the release behind a green run. Inside the leg, the canonical tag is cut before lock generation (it never waits on the registry), and lock generation retries with backoff (`BOS_STARTER_LOCK_ATTEMPTS`) because registry metadata is eventually consistent. The post-train invariant verifies the release record — tag plus all six lock assets — alongside npm, pointer, slot, and image, so a partial release can no longer certify green.
