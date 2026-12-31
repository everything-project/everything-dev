---
"everything-dev": patch
---

Two regression fixes from the Dec 28 nightly/deploy failures, plus the deepening
that makes their class structurally impossible:

- **CSR mount container** — #1920 routed every client-only compose into `#root`,
  but the route tree renders document-level components and react-dom only gives
  a Document container the special handling that tree needs: after any auth
  redirect the renderer wedged and every `[dev:csr]` browser test starved. The
  client mount is now uniformly `document` — the one container, matching TanStack
  Start's default entry (`hydrateRoot(document, <StartClient/>)`) and Next's
  document-level hydration; hydrate-vs-client-render stays the only distinction.
- **Deploy unknown-keys gate** — #1908 round-trips the descriptor's required
  root `name` into the authoring shape, but `BosConfigSchema` never declared
  it, so every deploy from a config carrying `name` (the platform itself and
  every minimal-init child) died at preflight with "unknown keys: name".
- **One authored-root registry** — the field set lived in five hand-kept places
  (descriptor Struct, both projections, and two config Structs), and they had
  drifted: `name` (the outage), `title`/`description`/`starter` absent from the
  authoring schema's validation, `publish.verification` unaccepted by the
  descriptor. `AuthoredRootFields` declares each field once; every surface and
  both projections derive from it, so a new authored field lands in one place.
  `SeedPairSchema` and `TypeDeclarationsSchema` lose their public exports —
  internal to the registry now.
