---
"everything-dev": patch
---

Surface codegen failures from `bos build` with the underlying cause instead of a bare "Could not generate code artifacts", and make composed-route type widening tolerate small route trees whose `FileRouteTypes.id` union fits on one line (previously `bos typecheck` failed with `missing to union` on a freshly scaffolded app).
