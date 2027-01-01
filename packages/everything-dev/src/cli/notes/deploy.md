**Tiers (#1735):** with `ci.railway.service` (or an owned runtime image — a Dockerfile at the config root or `BOS_IMAGE`) the train is **self-deploy**: after the publish it runs the runtime-image leg, the optional smoke gate, and the Railway redeploy. Without one it is **hosted**: the train ends at the publish, the platform's shared host serves the config, and no `RAILWAY_TOKEN` is needed.

**Image legs** (image / smoke / railway) report per-leg outcomes (✓ ok / – skipped / ✗ failed) and are tier-aware (ADR 0020/0021): a runtime that owns its image is "root" and must pin a digest before Railway; a runtime inheriting the universal image is "child" — its image ref derives from the platform release manifest (`release:` pin, ADR 0034). The deploy exits 0 whenever the config publishes and no leg failed. `ci.image` in an authored config fails the deploy with a migration pointer.

```bash
bos deploy                              # the full train, tiered by the authored config
bos deploy --packages local             # build/upload only this repo's local workspaces
bos deploy --service my-railway         # override the Railway service (makes the deploy self-deploy)
```
