---
"everything-dev": minor
---

The namespace guard is now callable from handlers, not just middleware: `everything-dev/api` exports `assertNamespaceAccess` and `callerNamespaceGrants` — the same trust rules `requireNamespace` enforces, for surfaces whose target namespace is server-derived (a recorded row) rather than caller-supplied input. The api shell's stage plane uses them: stage destroy/status guard on the stage's recorded owner (unrecorded stages report not-found without probing the substrate), deploy refuses a stage name already owned by another namespace and records the deploying namespace as the owner, and the stages list is scoped to the caller's own, linked, and (for API keys) scoped namespaces.
