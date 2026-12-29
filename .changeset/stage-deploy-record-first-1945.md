---
"everything-dev": patch
---

A stage deploy records its intent first (#1945): the `hosting.stages.deploy` route writes the `stage_deployments` row with a `deploying` status before the substrate boots and settles it to `deployed`/`error` afterwards, so a deploy that outlives the API's 30-second deadline leaves a stage the console can see and destroy instead of an invisible orphan. The deploy contract gained a `deploying` status, and the `/deploys` console polls the fleet while any stage is settling and treats a cut request as "still settling on the substrate".
