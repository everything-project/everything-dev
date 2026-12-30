---
"everything-dev": patch
---

Dev overlays (`bos.dev.ts`) work again (#1942): a new `DevOverlay({ ... })` constructor (exported from `everything-dev/descriptor`) authors a `Partial<AppDescriptor>` overlay without the full descriptor's identity keys — `App(...)` remains the strict authored constructor and a misuse now fails with the remedy instead of a bare "Missing key at [\"name\"]" — and a dev overlay now merges over the release-stamped tree when one exists, instead of discarding the stamp.
