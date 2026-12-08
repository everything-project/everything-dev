# 0070 — The db surface is a shared runtime module (process singleton)

Date: 2026-12-08
Status: Accepted

Depends on: [ADR 0037](./0037-sonner-shared-singleton.md) (shared
singletons across remotes — the mechanism and its catalog-pinning defense),
[ADR 0044](./0044-per-identity-pglite-data-dirs.md) (the data-dir lock and the
in-process double-open registry this makes process-wide), [ADR 0069](./0069-runtime-image-glibc.md)
(the glibc base whose native prebuilds the shared copy loads).

## Context

`everything-dev/db` was not in the Module Federation shared list, so every
plugin remote bundled its own copy of the db driver — including
`db/lockfile.mjs`, whose lazy `createRequire(import.meta.url)` loads the
native `fd-lock` relative to the module's location. Inside a bundler that
anchor is a lie: rspack rewrites `import.meta.url` to the *build-time* path,
so the deployed bundle carried
`createRequire("file:///home/runner/work/…/dist/db/lockfile.mjs")` — a path
that exists only on the CI runner that built it. In the runtime image the
require failed (`Cannot find module 'fd-lock'`), every DB-backed plugin failed
at driver-open, `/api/*` served 503, and the smoke boot gate rolled the
publish back (run #716). The same per-remote copying had a second, quieter
defect: each bundled copy carries its own module state, so the driver's
in-process double-open registry (`openPgliteDirs`) was per-bundle-copy, not
per-process — two remotes in one process could each open the same PGlite dir
once and still corrupt it (ADR 0044's in-process guard did not actually span
the process).

## Decision

`everything-dev/db` joins the core shared-singleton list
(`CORE_SHARED_DEPS`, resolution `subpath` — the mechanism the ui list already
uses for `everything-dev/ui/*`). Plugin remotes stop *serving from* bundled
db copies: the expose graph no longer inlines the driver, imports resolve
through the share scope to the host-provided share (`strictVersion`, version
recorded in each bundle's manifest and checked by `bos mf check` and the
runtime's shared-identity gate). The runtime's provider imports the share
through a non-analyzable specifier — every-plugin declares no dependency on
everything-dev (inverting the edge would cycle), so the bundler must leave
the import for runtime resolution from the co-shipped sibling. Verified
2026-12-08 with a runtime probe against a built proposals remote: the
host's real-file copy is the copy that loads — on the version tie the share
scope keeps the host's registration, so rspack's emitted fallback chunks are
dead bytes, never evaluated while the host provides.

## Consequences

- The lazy native lock resolves from real files in every environment the
  platform ships (image, child app, dev checkout) — the anchor assumption in
  `lockfile.ts` ("location-relative resolution is correct in every layout")
  is true again because the layouts that lied are gone.
- The driver's in-process registry, the engine-module state, and the lock
  provider are one instance per process; the double-open guard spans the
  process as ADR 0044 always claimed it did.
- Old deployed bundles (without the shared entry) still boot against a new
  runtime — the identity check skips names a manifest doesn't carry — but
  their bundled db copies retain the broken anchor; the single release train
  rebuilds plugins with the host, so a config pin never outlives its
  generator. `bos mf check` remains the drift gate.
- The db surface's version is now part of the strict-singleton identity: an
  everything-dev version bump is a fleet-wide bundle rebuild, which the
  release train already is.
- rspack still emits the shared entry's fallback chunks (dead bytes under
  provider-present negotiation — it ignores `import: false` for this entry
  shape, unlike rsbuild); they cost bundle size, not correctness, and the
  strict-singleton gate turns a provider mismatch into a loud load failure
  rather than a fallback evaluation.
