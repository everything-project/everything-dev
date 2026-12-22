---
"everything-dev": minor
---

Retire `computeSriHashForUrl` from `everything-dev/deploy/integrity` — zero callers in the monorepo; the verification spine uses the `Verifier` engine and the live path is `verifySriForUrl`. If you imported it directly, switch to `verifySriForUrl` (streamed-hash behavior with `maxBytes` enforcement lives there).
