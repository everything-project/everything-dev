---
"everything-dev": patch
---

The deploy train now verifies ADOPTION, not just publish success (#1465): after a promotion, `bos deploy` polls the deployed domain's `/.well-known/version` until `pointerDigest` matches the deploy's and `watch.lastOutcome` is healthy, within a 10-minute budget (the host watch's adopt retries back off to 5 minutes). A host stuck on `swap-failed`, `held` or `pointer-unreachable` — or one that never adopts — fails the deploy with the observed outcome in the error, because the config stays published while the previous generation serves (a mixed generation). The promote probe now also reads `watch.lastOutcome`, an idempotent "already up to date" publish carries the pointer digest so recovery re-dispatches still verify adoption, and `BOS_SKIP_ADOPTION_VERIFY=1` is the explicit opt-out (announced in the output). The platform deploy train gained an `adoption` job that re-verifies the serving host on every deploy.
