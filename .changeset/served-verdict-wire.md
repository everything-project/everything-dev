---
"everything-dev": minor
---

The served-verdict wire (ADR 0084): the host's compose guards record their verdict into the serving generation's compose state, and `/.well-known/version` serves it as `composition` — `{ coherent, checks }` per the `RequirementCheck` record, with the version subpath `everything-dev/composition/verdict` exported for consumers. Findings are data: an incoherent capture names the requirement, expected/actual, and the realign; a coherent generation records the holds that gated it.
