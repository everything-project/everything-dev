---
"everything-dev": minor
---

One credential story: `bos login` is the only credential path (#1840). The `--key` and `--custody` flags no longer parse — the scoped publish delegate and the custody wallet registration ride every login, and publishes prefer the login session (the scoped deploy key relays for its bound account with the server-held signing key, no local NEAR key anywhere). `--private-key` / `NEAR_PRIVATE_KEY` remain as the self-tier escape hatch documented only under ADR 0079. Docs, skills, and remediation strings teach only the one path.
