---
"everything-dev": patch
---

Never-regress type generation, and resolution warnings surface in `bos doctor`.

- **#1765** — the composition map no longer regenerates core-only when a plugin ui is unreachable at generation time (a builder mid-restart): owners still declared this generation whose composed route set shrank keep the previous generation's routes (whole-owner restore, so parent chains stay intact), with a warning naming the owner. The route-tree widening runs on the merged set.
- **#1725** — an unresolved pinned version manifest (the "continuing unpinned (development)" fallback) now lands in the resolution session's warnings, and `bos doctor` renders them under *resolution warnings*. The dev-continue-unpinned posture itself is unchanged (it is the propagation reality ADR 0078 documents); the degraded state is no longer a one-line warn among spinner output.
