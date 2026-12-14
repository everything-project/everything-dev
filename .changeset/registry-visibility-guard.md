---
"everything-dev": patch
---

Deploy trains verify the runtime image is anonymously pullable before the boot gate: one credential-less GHCR read of the pinned digest. A package that flipped private (GHCR packages land private under a new org) used to survive the whole train — the smoke gate pulls with build-time credentials — and surface as a dead Railway deployment (the 2026-12-13 outage; Railway pulls anonymously by design, ADR 0021). The train now fails loud with the flip-public fix, the deploy result carries the new `registryVisibility` leg, and the nightly registry sentinel runs the same check against the published release image.
