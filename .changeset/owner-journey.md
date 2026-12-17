---
"everything-dev": minor
---

The owner journey: `bos init` prompts for the publish account and ships without one when skipped (the parent's account is no longer the silent fallback); the default scaffold arms `seed.auth.ownerAdmin` so the bound owner becomes the app's admin; `bos login` binds the approving wallet into an unbound `bos.app.ts` and the seed phase re-runs the owner bootstrap when the bound identity changes (no version bump needed); `bos deploy` refuses an unbound account loud with the binding recipe. Session login is the primary publish identity — custody stays the agent/AFK lane (plan 109 / ADR 0073 follow-through).
