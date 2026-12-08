# 0069 — The runtime image is glibc (bookworm-slim), not Alpine

Date: 2026-12-08
Status: Accepted

Depends on: [ADR 0021](./0021-universal-runtime-image.md) (the universal runtime
image this base serves), [ADR 0036](./0036-three-pin-planes.md) (the digest-pinned
image plane this re-pins), [ADR 0044](./0044-per-identity-pglite-data-dirs.md)
(the kernel-flock data-dir lock whose native backing forces the question),
[ADR 0070](./0070-db-surface-shared-runtime-module.md) (the shared db surface
that made the lock's runtime resolution load-bearing).

## Context

The universal image was built on `mirror-node:24-alpine` — a digest-pinned
mirror of the upstream Alpine tag, chosen by inheritance from the upstream
image's default variant, never defended in a record. Alpine means musl, and the
native-addon prebuild ecosystem is glibc-first: `fs-native-extensions` (the
flock provider under `fd-lock`, and the process registry's lock) ships
prebuilds for darwin, linux-x64 glibc, and win32 — **no musl variant**
(verified 2026-12-08: loading it in a throwaway `node:24-alpine` container
fails with `Cannot find addon`). Until the PGlite lock became a kernel flock
(ADR 0044 amendment, #1194) every native dependency in the runtime image was
optional and guarded, so the gap hid behind a caught require and a
`console.warn` — the smoke container even printed
`registry flock unavailable on this platform` while booting "green". The #716
deploy failure turned the gap loud: the formally-verified data-dir lock needs
its native provider in the container that the smoke gate boots.

The alternative — staying on musl — would have meant either building the addon
in-image with a musl toolchain (a per-upstream-version maintenance obligation
against a third-party addon), or abandoning the kernel flock the formal model
demands (re-opening the double-hold window). Both cost more than the base
image.

## Decision

The runtime image base is `node:24-bookworm-slim` (glibc), mirrored into this
repo's own org: `mirror-images.yml` gains a `mirror-node:24-bookworm-slim`
matrix entry, and the Dockerfile pins the upstream manifest-list digest
(`sha256:f3690d9d…`) against `ghcr.io/everything-project/mirror-node` — the
mirror copies manifest bytes, so the digest is identical end to end. The
mirror namespace moves from `ghcr.io/nearbuilders/*` to
`ghcr.io/everything-project/*` in the same train: the repo moved to the
`everything-project` org on 2026-12-01, whose GitHub App installation has no
write access to the NEARBuilders namespace — the 2026-12-07 refresh failed
with `403 Forbidden` ("installation does not exist"), leaving the old mirror
stale and any new tag unpublishable. The repo's own namespace is where its
image writes provably work (the deploy train already pushes
`ghcr.io/everything-project/everything-dev` from the same token), and it
removes the one cross-org dependency from the base-image supply chain.
Alpine's `apk`/busybox user-management incantations become
`apt-get`/`adduser --system`. The prune's libc-aware prebuild selection
(`prune-runtime-node-modules.ts` detects musl via `/etc/alpine-release`) needs
no change: on a glibc builder it keeps the glibc prebuilds, which is now
correct rather than coincidental.

## Consequences

- The image grows by the debian-slim delta (~40 MB uncompressed) — accepted;
  the runtime plane's pin is about correctness and patch velocity, not size.
- The mirror namespace is this org's own — the base-image supply chain no
  longer crosses orgs. The new packages land private: flip
  `mirror-node`/`mirror-redis` public in package settings once, and dispatch
  `mirror-images.yml` before the first deploy that pulls the new base.
- Every native addon in the image now loads where it ships: the process
  registry's flock works in the container (the long-standing
  `flock unavailable` warning disappears), and `fd-lock`'s provider loads.
- A `try { require(native) } catch { degrade }` is no longer excused by
  musl: optional-guarded native requires in shipped code are treated as
  installation defects (fail loud). The registry's unlocked-write degradation
  is removed in the same train.
- Alpine is still mirrored (the matrix keeps the tag) for anything that wants
  it; nothing in this repo consumes it anymore.
