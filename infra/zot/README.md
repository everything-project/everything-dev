# The tenant artifact registry (plan 126 addendum D9)

**zot as a Cloudflare Container, backed by the `everything-oci-artifacts` R2
bucket — live at `https://citynodeinfra-zotregistry-live2aymqljvuqgemuiou4tdmgbv.elliot-c59.workers.dev`**

Everything is provisioned by [`infra/alchemy.run.ts`](../alchemy.run.ts)
(the `Zot` Container + the `ZotRegistry` proxying Worker in the
`CityNodeInfra` stack). Recreating the whole setup is:

```sh
pnpm run infra:deploy          # bucket (ZotArtifacts) + container app + worker
```

…plus the two secrets that are not in git:

- `infra/zot/config.json` — zot's config with the bucket-scoped R2 S3
  credential (see `config.example.json` for the shape; create the credential
  in the R2 dashboard scoped to `everything-oci-artifacts`)
- `infra/zot/htpasswd` — one bcrypt line: `platform:<bcrypt-hash>`
  (`htpasswd -Bbn platform '<secret>'`)

Both are `COPY`ed into the image at build time; the image lives in Cloudflare's
**private** managed registry (`registry.cloudflare.com/<account>/…`).

## How it works

- `infra/zot/Dockerfile` — the official distroless zot image (binary at
  `/usr/local/bin/zot-linux-amd64`, config at `/etc/zot/config.json`); no
  shell in the image, so no `RUN` and no script entrypoint.
- `infra/src/zot-worker.ts` — a Durable Object class (always awake:
  `sleepAfter` set to a huge duration) that proxies every request to the
  container's registry port; the Worker's public URL **is** the registry.
- `config.json` uses `storage.storageDriver` with
  `regionendpoint` (S3-compatible mode) — `region: "us-east-1"` (the aws-sdk
  v1 rejects `"auto"`; R2 ignores the region with an explicit endpoint) and
  `dedupe: false` (no remote cache database).

## Auth

`platform` / the htpasswd credential — the only identity. Unauthenticated
requests get the standard `401` Docker-registry challenge. Users never see
these credentials: `bos deploy` authenticates to everything.dev and the
platform pushes (plan 126 addendum D2).

## Known history

- Fly Machines: zot hangs before binding the port on firecracker-based
  machines (reproduced on minimal config; filed upstream as
  [project-zot/zot#4943](https://github.com/project-zot/zot/issues/4943)).
  Railway was evaluated as the fallback. Cloudflare Containers won on cost
  (zero egress) and account consolidation.
