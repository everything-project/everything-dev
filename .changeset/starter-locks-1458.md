---
"everything-dev": patch
---

Prebuilt starter locks for `bos init` (#1458): the release leg now generates a resolved pnpm-lock per starter composition (the plan-067 matrix — 2 levels × 3 compositions), gated on catalog drift before the release publishes, and uploads them as assets on the canonical `v<version>` release. `bos init` fetches the matching lock (cached alongside the template under `~/.cache/everything-dev/templates/locks/`), verifies it against the stamped catalog, writes it, and installs `--frozen-lockfile` — same release, same lock, same tree, zero registry resolution. Any gap (no lock asset yet, drift, a failed frozen install) falls back to today's live resolution with a notice, so spawns keep working against every existing release.

Also fixes the platform catalog freeze for pnpm-12 multi-document lockfiles: `resolveExactCatalog` read only the first YAML document, so range rows never froze to the versions the release was built with and the published release manifest carried live ranges — a spawned child's install floated past its release pin. Now every document is read and importers merge.
