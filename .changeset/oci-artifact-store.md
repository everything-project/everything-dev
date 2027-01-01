---
"everything-dev": minor
---

OCI artifact storage — the write-both migration (ticket 18, plan 126).

`bos deploy` with `BOS_OCI_REGISTRY` configured additionally pushes every
workspace dist to an OCI registry (GHCR) alongside the legacy upload path:
one artifact per dist, the config carrying the per-file sha384 SRI map (the
config IS the version manifest), tagged with the content-addressed version-dir
id, and verified identical to the legacy bytes or the deploy fails. Registry
outages degrade to a warning while the legacy path serves reads; `BOS_OCI_REQUIRED`
hardens that. `bos check --leg pins` reads bytes from the registry when
configured (CDN fallback per file). Users authenticate to everything.dev only —
registry credentials are the platform's (GitHub App installation tokens minted
at deploy time). Legacy-only behavior is unchanged when `BOS_OCI_REGISTRY` is
unset. See `docs/agents/oci-registry-credentials.md`.
