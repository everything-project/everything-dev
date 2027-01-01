# infra/zot — the tenant artifact registry

zot over R2 (plan 126 addendum D9): one container, no database, blobs and
manifests in the `ZotArtifacts` R2 bucket. Provisioned by
[`infra/alchemy.run.ts`](../alchemy.run.ts) (`zot.*` in the stack output);
served by the Railway service `zot-registry`.

## Provisioning

1. `alchemy deploy` the infra stack (needs Cloudflare credentials) — creates
   the bucket + a scoped S3 token. The stack output carries `zot.s3Endpoint`,
   `zot.s3Region`, `zot.s3AccessKeyId`, `zot.s3SecretAccessKey`,
   `zot.bucketName`.
2. Create the Railway service from `railway.toml`; wire the stack output into
   its variables (`S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`).
3. Generate `htpasswd` (`htpasswd -Bbn platform '<credential>' > htpasswd`) and
   set it as a Railway volume/secret — it is mounted at `/config/htpasswd`.
   The `platform` user is the deploy train's and node plane's identity; there
   are no other users.
4. Point `BOS_OCI_REGISTRY` / `BOS_OCI_USER` / `BOS_OCI_TOKEN` (platform side)
   at the service's public domain and the `platform` credential.

## R2 quirks checklist (verify on the spike push, before any real dist)

- **`region: "auto"` + account endpoint**: zot's S3 config must carry
  `https://<account_id>.r2.cloudflarestorage.com` and `s3ForcePathStyle: true`
  (R2 rejects virtual-host style). Both are in `config.json`.
- **Multipart part size**: R2's minimum part size is 5 MiB (except the last
  part). `multiPartUpload.partSize` is 8 MiB so every part clears the floor;
  a smaller part on an R2 upload aborts the whole blob PUT. A dist's largest
  file sets the ceiling — verify the biggest real chunk uploads whole.
- **Cache**: `cacheDriver: inmemory` keeps manifest lookups off R2 metadata
  round-trips. In-memory is correct for this shape (single instance, small
  working set); revisit only if the registry ever scales horizontally.
- **Blob download path**: check on the spike whether zot proxies the stream or
  302-redirects to a signed R2 URL. If it proxies, the Railway container's
  bandwidth is the pipe (the node plane pulls full dists) — watch it. If it
  redirects, confirm presigned URLs work against the service's public domain
  (no custom-domain surprises).
- **Auth**: htpasswd (bcrypt) + per-repository access control; the `platform`
  user holds all actions, the default policy allows nothing. Users never see
  these credentials — `bos deploy` authenticates to everything.dev and the
  platform pushes (plan 126 addendum D2).

## Retention / GC

zot's tag-retention policies are the GC anchor mechanism (addendum D4/D6):
live deploy records anchor their version-dir tags; superseded releases sweep
on TTL. The GC drill models these policies before the fallback is deleted.

## Failure semantics (migration window)

- Digest mismatch between the legacy path and this registry → deploy fails,
  always.
- Registry unavailable → warning note, deploy proceeds on the legacy path
  until `BOS_OCI_REQUIRED` flips (ticket 18 step 2→3).
