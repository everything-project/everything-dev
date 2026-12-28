# Prototype: oci-artifacts

Plan [126](../../126-oci-artifacts-spike.md) — ticket
[#1755](https://github.com/everything-project/everything-dev/issues/1755) (epic
[#1738](https://github.com/everything-project/everything-dev/issues/1738)).
Detached single-project workspace, **zero runtime dependencies** (the zero-dep
choice is the client-question evidence), runs on stock Node 26's type stripping.

## Run

```sh
# 1. a throwaway registry
docker run -d --name oci-spike-registry -p 127.0.0.1:15000:5000 \
  -e REGISTRY_STORAGE_DELETE_ENABLED=true registry:2

# 2. the round trip: source archive + bundle set + composition index
node --experimental-strip-types src/1-push-pull.ts

# 3. the read-path comparison (static origin vs registry blobs)
node --experimental-strip-types src/2-compare.ts

# 4. the boot leg — needs the repo's ui/dist built (pnpm run build at the root)
#    and runs through the repo's REAL verification spine (tsx imports the TS sources)
node --import tsx src/3-boot.ts

# 5. the write-path comparison — needs the upload app booted locally:
#    cd apps/upload && BOS_STORAGE_BOOTSTRAP_API_KEY=api_spike_local \
#      BOS_STORAGE_BOOTSTRAP_ACCOUNT=spike BOS_STORAGE_BOOTSTRAP_GATEWAY=spike.local \
#      node --import tsx --conditions=development server.ts
node --experimental-strip-types src/4-write-compare.ts

# GHCR arm (any probe): real-internet registry
OCI_REGISTRY_URL=https://ghcr.io OCI_REPO=<owner>/<repo> \
  OCI_TOKEN=<pat with read/write:packages> OCI_USER=<account> \
  node --experimental-strip-types src/1-push-pull.ts
```

`tsx` resolves from the repo root's node_modules (this directory lives inside
the repo tree), which is also how probe 3 imports the real
`packages/every-plugin/src/remote-runtime/integrity-spine.ts`.

## Layout

- `src/registry.ts` — the zero-dep OCI Distribution v1.1 client (the artifact).
- `src/fixtures.ts` — a realistic bundle dist + workspace source tree.
- `src/1-push-pull.ts` — the three artifact families, byte-identical round trip.
- `src/2-compare.ts` — read path: static origin vs registry, sha384-verified.
- `src/3-boot.ts` — real `ui/dist` through the real spine, two legs (gateway /
  native blob URLs), compiled at the exact point MF's loader evaluates.
- `src/4-write-compare.ts` — the real upload app vs OCI push.
- `src/debug/capacity-repro.ts` — registry-free repro harness for the spine
  observation recorded in plan 126 (finding 6).
