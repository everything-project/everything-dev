---
"everything-dev": patch
---

Stage deploy convergence (#1950): the docker adapter pulls the image pin before creating a container (falling back to a local-only image, failing with a remedy naming the pin otherwise), stage rows stuck at `deploying` after a crashed deploy settle on read from the substrate's observed state, and the /deploys "Deploy stage" helper distinguishes a missing published pointer from a release record that pins no image.
