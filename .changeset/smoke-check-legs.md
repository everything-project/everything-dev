---
"everything-dev": patch
"every-plugin": patch
---

Fix the self-deploy boot gate and finish the `bos check` retirement sweep. The deploy smoke still spawned the retired `bos mf check` and `bos verify` commands in-image — `bos mf check` failed with `runtime.client[wiring.key] is not a function` (the command's handler was removed when it retired into `bos check`'s composition leg, but its CLI registration survived), failing every self-deploy's post-publish smoke and rolling back the config. The smoke legs now run `bos check --leg composition` and `bos check --leg pins`; the orphaned `mfCheck` command meta is gone, and the spawn-loop gate, regression-env resolution, child-deploy drift alarm, scaffolded docs, error suggestions, and the remaining docs/skills copy all point at the surviving `bos check` legs.
