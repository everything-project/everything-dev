---
"everything-dev": patch
---

fix(everything-dev): `bos stage deploy` regains an explicit `--org` pass-through (issue #1835). The Fly org rode implicit token resolution since the credentials mint grew its own `--org` — a deploy against a token spanning a different org landed in the wrong org silently, and `fly-replay` tenant routing (ADR 0062 §5) requires the stage app and the host app to share one org. The flag now travels the seam: `StageDeployOptionsSchema.org` → the deploy handler → `FlyHostingOptions.org` → `Fly.App`'s `orgSlug` (omitted by default, so the implicit token-carried resolution stays the default shape). Plan 078's documented `--org "$FLY_ORG"` command parses again, and the `cli-reference` skill names the flag.
