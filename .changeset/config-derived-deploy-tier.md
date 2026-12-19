---
"everything-dev": minor
---

One deploy command, execution tier derived from the authored config (#1735).

- `bos deploy` resolves its execution tier from the authored config and the runtime-image markers — `ci.railway.service`, the root's Dockerfile / `BOS_IMAGE`, or an explicit `--service` — never from which credentials happen to be set: with a service or an owned image the train is **self-deploy** and runs the image, smoke, and Railway legs as before; without one it is **hosted** and ends at the publish — the platform's shared host serves the published config, no image or Railway legs run, and no `RAILWAY_TOKEN` is needed. `--service` names a service and opts into the self-deploy legs. Hosted trains no longer resolve the platform image pin, so a hosted child's deploy can no longer fail on a manifest/registry fetch. The train discloses its tier under a `Ship` phase header, the dry-run reports it, the result carries it, and the train warns up front — before anything builds — when a self-deploy config has no Railway token or when tokens are set but the config names no service; a `--require-smoke` demand on a hosted train fails before the build.
- The retired `--deploy` flag on `bos publish`/`bos build` now answers with a migration pointer to `bos deploy` instead of a bare unknown-option error.
- `bos publish`'s result summary no longer prints vestigial build fields — it is the config-only republish (the hotfix/rollback path), and `bos deploy` is the full train.
- Truth sweep: shipped skills (publish-sync, cli-reference, init-upgrade, super-app, plugin-development, dev-workflow, extends-config, registry), runtime error messages (host compose, every-plugin shared-identity), host test helpers, READMEs, the book, the deploy-flow doc, self-deploy.md, and ADRs 0003/0007/0015/0020 now teach the one-command model; the retired-command guard test walks every shipped skill tree for `bos publish --deploy` and `bos build --deploy` alongside `bos sync`.
