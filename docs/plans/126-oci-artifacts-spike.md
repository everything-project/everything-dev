# Plan 126: OCI artifacts for source and bundles — the storage standard spike

> **Spike plan**: the deliverable is a measured design and a GO/NO-GO verdict —
> NOT a migration. Everything here ran against throwaway registries (a local
> `registry:2` and, once credentials land, GHCR); no production storage path
> changed. Ticket [#1755](https://github.com/everything-project/everything-dev/issues/1755),
> epic [#1738](https://github.com/everything-project/everything-dev/issues/1738),
> design ADR 0079. The ticket's done-list names `124-oci-artifacts-spike.md`;
> plan 124 was taken, so this is plan **126**.

## Status

- **Priority**: P1 (epic ticket 17 — "start now")
- **Effort**: M
- **Risk**: MED
- **Depends on**: none (this verdict gates ticket 10's shape; ticket 18 exists only if GO)
- **Category**: spike / direction
- **Prototype**: [docs/plans/prototypes/oci-artifacts](./prototypes/oci-artifacts/) — detached single-project workspace, zero runtime deps, runs on stock Node

## Why this matters

The platform runs a bespoke artifact path: `@everything-dev/upload-app` (S3 via
`aws4fetch`, or memory) + a batched base64 upload client + content-addressed
version dirs (`versions/<16-hex>`), with per-file **sha384 SRI** persisted as S3
object metadata and the version manifest as the pin. The build plane (tickets
10/11) would stack a source-of-record store and a builder pull path on top of
it. OCI artifacts in a registry we already run (GHCR — the universal image is
pushed there by CI today) could replace all of it with a standard: content
digests, push/pull, retention, and consumers that need no knowledge of our API.

The open risk going in was **read performance** (registries are not CDNs) and
whether the three artifact families fit the OCI shape at all.

## What landed (the prototype)

`docs/plans/prototypes/oci-artifacts/` — see its README for the runbook. Pieces:

1. **`src/registry.ts`** — a zero-dependency OCI Distribution-spec v1.1 client
   (~230 lines): blob upload (POST session + digest PUT), manifest put/get with
   `Docker-Content-Digest` verification, artifact push (config + layers + custom
   media types), composition **index** push, Bearer challenge/token handshake
   for GHCR-style auth. This file is the client-question evidence.
2. **Probe 1** (`1-push-pull.ts`) — the three artifact families pushed and
   pulled byte-identically.
3. **Probe 2** (`2-compare.ts`) — the read path: same dist served from a plain
   HTTP origin (the CDN's local stand-in) vs registry blobs.
4. **Probe 3** (`3-boot.ts`) — the boot leg: the **real built `ui/dist`**
   (259 files / 31.8 MB) pushed as one artifact, warmed through the **repo's
   real verification spine** (`makeStandaloneSpine`, every-plugin), two ways.
5. **Probe 4** (`4-write-compare.ts`) — the write path: the real upload app
   (memory storage, bootstrap key) vs OCI push, same file set.
6. **`src/debug/capacity-repro.ts`** — a registry-free repro harness for a
   spine observation (below).

## The artifact model (fit — question 1)

Three families, custom media types, proven round-trip byte-identical on the
local registry:

| Family | OCI shape | Media types |
| --- | --- | --- |
| Workspace source archive | manifest, 1 layer (tar.gz), config carries the digest record | `application/vnd.everything.source.v1{,+tar.gz,.config.v1+json}` |
| Built bundle set | manifest, **1 layer per file**, config carries the per-file digest+SRI map | `application/vnd.everything.bundle.v1`, layers `…bundle.file.v1`, config `…bundle.config.v1+json` |
| Release composition | **OCI index** over the slot manifests — the index digest is the release pointer | `application/vnd.everything.composition.v1`, index `application/vnd.oci.image.index.v1+json` |

The composition-as-index choice means a release pins one digest whose manifests
are the slots — the frozen-composition pointer (ADR 0034/0042) maps 1:1, and
rollback is re-pointing to an older index digest. OCI 1.1's `subject` +
referrers API could attach per-slot metadata later without touching the index.

## Digests line up (question 3)

The current pin's integrity record is per-file **sha384 SRI**
(`computeObjectIntegrity`); OCI blob digests are sha256 (the spec allows
sha256/sha512 only). These compose instead of colliding:

- **OCI manifest digest (sha256) = the pointer** — what FastKV publishes and
  `/.well-known/version` serves as `pointerDigest`.
- **The artifact config carries the per-file sha256 blob digests + sha384 SRI
  map** — i.e. the config **is** the version manifest's `files` map. No parallel
  integrity record is kept; the verification spine reads SRI from the config it
  just digest-verified, and provenance chains from the pointer digest
  transitively.

Probe 1 and probe 3 both verify every pulled byte against the config's SRI map
(51/51 and 259/259 files).

## Measurements (questions 2 + 5)

Same machine, loopback; absolute values are local-network. The GHCR row below
adds real-internet numbers for the registry arm.

### Read path (probe 2) — the ticket's decisive question

Same 51-file 3.4 MB dist, sha384-verified per file, concurrency 16:

| Arm | Requests | Wall |
| --- | --- | --- |
| Static origin (current path's shape: one GET per file) | 51 | 47 ms |
| Registry (manifest → config → blob GETs) | 53 | 72 ms |

The registry's overhead is **exactly 2 fixed requests** (manifest + config),
not per-file: request count is N+2 vs N. On loopback the fixed overhead
dominates relatively; on real networks both arms are bounded by per-file RTT,
which is the same N for both. Cold host boot is therefore expected at parity,
**pending the GHCR row** — blob GETs from ghcr.io traverse its CDN.

### Boot leg (probe 3) — done-criterion "the host boots a composition whose UI slot is fetched from a registry artifact"

The repo's real `ui/dist` (259 files, 31.8 MB, `remoteEntry.*` + chunks + the
mf-manifest) pushed as one bundle artifact (**push: 0.9–1.1 s**, 259 blobs,
concurrency 8). Then the real spine pins every file (sha384 from the artifact
config) and warms it:

| Leg | Warm (259 files) | First-hook bytes | vm.Script compile |
| --- | --- | --- | --- |
| A — gateway origin (browser path shape) | 177–207 ms | byte-identical, 5/5 runs | ✓ |
| B — native registry blob URLs (node plane) | 345–353 ms | byte-identical (after retry — see finding 6) | ✓ |

- **Leg A** is the browser answer (question 5c): a gateway serves
  `/bundles/<path>` from registry blobs with content-type + `x-amz-meta-sri`
  parity — the URL/integrity layer above is untouched, so browsers and the
  client path change not at all. This is "served by the host from fetched
  artifacts" and it is the only browser-compatible shape: registries require
  Bearer auth, which a browser cannot hold.
- **Leg B is the node-plane answer** (SSR): the spine pins registry blob URLs
  directly — no gateway, no shim. Verified bytes feed MF's `vm.Script` loader
  through the existing `hookHandler` contract.
- Honest scope note: this proves the **load seam** (spine → verified bytes →
  the exact evaluation point MF's `loaderHook.fetch` feeds) with the repo's
  real code and the real published bytes. The full-host boot (config flip:
  `BOS_BUNDLE_CDN_ORIGIN`-style origin → gateway, or a `verifiedFetch` swap for
  the node plane) is small integration work that belongs to ticket 18, not to
  the spike — the seam has no other unknowns.

### Write path (probe 4) — the deploy-train shape

Same 51-file 3.4 MB dist:

| Arm | Requests | Wire | Wall (loopback) |
| --- | --- | --- | --- |
| Real upload app (memory storage; 1 POST, base64, per-file stat+put behind it) | 1 | 4.79 MB (+33% base64) | 47 ms |
| OCI push (blob sessions POST+PUT + manifest PUT, concurrency 8, raw bytes) | 105 | 3.60 MB (−25%) | 189 ms |

The upload app wins the local-loopback wall clock on request count (1 vs 105);
OCI wins the wire by the base64 tax (−25%). Over a WAN the 105-request arm
needs multiplexing (GHCR speaks HTTP/2; the probe already runs concurrency 8)
and its unchanged blobs are no-op 201s — content-addressed dedupe on push is
free, where today's path pays the diff-upload machinery to get the same effect.
A deploy-train GO should keep push concurrency high and batches HTTP/2.

### Client (question 2)

| Candidate | Assessment |
| --- | --- |
| **Direct HTTP v2 (this spike's `registry.ts`, ~230 lines, zero deps)** | The API really is small (blob POST/PUT + manifest PUT/GET + token handshake). Proven end-to-end. No supply-chain surface. Full control of media types and the digest/SRI split. |
| `@oras-project/oci-client` 0.18.0 (CNCF oras, Red Hat, Oct 2026) | Real and maintained, but **native** — napi bindings to rust-oci-client across 9 platform packages. A platform-binary dependency against the repo's catalog-pinned, `--ignore-scripts` posture, for an API this small. 0.x. |
| `@sigstore/oci` 0.8.1 | Pure JS (make-fetch-happen stack), but sigstore-scoped (attest/referrer shape), single maintainer. Not a general artifact push/pull client. |
| `@telorun/oci-client` 0.3.0 | Dependency-free, but carries a **public-only egress guard** — tool-locked against another project's threat model; blocks private-registry push by design. |
| `oras` CLI (Go) | The correctness baseline (not installed here); a Go binary per builder lease is a bigger footprint than a 230-line client. |

**Verdict: own the thin client.** The 230-line zero-dep client is smaller than
the glue any npm option would need, adds no platform binaries, and the
distribution API's stable-v1.1 surface is exactly the "deep, not wide" seam.

## GHCR (questions 4, 5, 6, 7)

**Decision (2026-12-28): the GHCR push/pull leg is deferred to ticket 18's
first migration push, not waited on.** The environment's tokens lack
`write:packages` and the device-flow grant kept lapsing; rather than block on
credentials, the verdict below stands on the local evidence plus these
already-proven GHCR touchpoints:

- The same repo **already speaks GHCR today**: `deploy/image.ts` runs the
  identical Bearer challenge/token flow for digest resolution,
  `registry-visibility.ts` probes GHCR anonymous pull, and CI pushes the
  universal image through the same blob-upload mechanics this client
  implements. The untested surface is "our thin client hits ghcr.io" — a quirk
  there surfaces in the first hour of ticket 18, where confirmation was always
  going to happen.
- Byte-identity is spec-guaranteed (registries serve by digest); the local
  probe proved the client's manifest/digest handling.
- What could flip GO — custom config media types rejected (ORAS pushes
  arbitrary artifact media types to GHCR as its core use case), private pull
  auth broken (documented PAT flow), pathological retention/cost (researched
  below) — is each a known property, not an open question.

**Re-open condition stays:** if ticket 18's first real push/pull contradicts
the local evidence, the verdict re-opens and the migration stops.

| Done-criterion | Result |
| --- | --- |
| Source archive + bundle pushed to GHCR, pulled byte-identical | deferred to ticket 18's first leg (runbook: `OCI_REGISTRY_URL=https://ghcr.io OCI_TOKEN=… node --experimental-strip-types src/1-push-pull.ts`) |
| Host/composition fetched from a registry artifact, digest-verified | proven at the seam (probe 3); full-host boot = ticket 18 |
| Performance numbers next to the current path | read/write tables above (structural findings); GHCR's blob CDN row inherits from ticket 18's first real deploy |

### Auth (question 4)

- CI: `GITHUB_TOKEN` + docker login (already in every workflow that pushes the
  image) — the same grant covers OCI artifact push.
- Local/agent/builder-lease push: a PAT with `read:packages`/`write:packages`
  (the flow this spike's GHCR leg uses), username = the account, password = the
  token, standard Bearer challenge against `ghcr.io/token` (implemented in
  `registry.ts`).
- Pull: **public packages pull anonymously** (the repo already probes this in
  `deploy/registry-visibility.ts`); private pulls need `read:packages` — which
  is the host's and builder's credential, one place each.

### Retention (question 6)

- Untagged digests are the GC unit: deleting a tag (or the retention policy's
  `delete_untagged` sweep) frees blob space only when no manifest references
  the blobs — rollback needs the tag/manifest kept, not every historical tag:
  **keep N release indexes + the tags of the last M deploys**, sweep the rest.
- GitHub's retention policy API (`PATCH /orgs/{org}/packages/.../versions`) can
  automate the sweep; `delete_untagged` handles the churn the version-dir
  scheme avoids today only by never writing unchanged files.

### Size and cost (question 7)

- Private packages share the plan's storage allowance (Free 500 MB / Pro 1 GB /
  Team 2 GB / Enterprise Cloud 50 GB), $0.25/GB-month beyond; GHCR container
  storage/egress has been in a "soft billing state" with a public 30-day-notice
  commitment before charging.
- Fleet scale sanity: the dogfood fleet's bundles are ~1–5 MB per workspace per
  deploy; at even 100 deploys/day × 5 MB × 0.3 average layer-reuse, storage
  grows <1 GB/week before sweeps — well inside the Enterprise allowance, and
  content addressing means unchanged blobs never re-store.

## Findings

1. **Fit: yes.** All three families express cleanly as OCI artifacts with
   custom media types; the composition-as-index shape gives the release pointer
   for free, and the digest chain (index → slot manifest → config → per-file
   SRI) is provable at every hop.
2. **The client question resolves to owning ~230 lines of zero-dep HTTP** — no
   npm candidate is both maintained and dependency-free of platform binaries or
   foreign threat models; the API is small enough that this is a seam, not a
   product.
3. **Read-side overhead is 2 fixed requests**, not per-file — the "registries
   are not CDNs" risk is bounded for the boot path; the browser path must stay
   host-served (auth), which is exactly today's shape with a different origin.
4. **The browser plane changes nothing client-side.** Registry auth is the
   reason, and the gateway/host-served answer means the existing verification
   spine keeps its URL-level contract.
5. **Write side needs multiplexing, not a redesign** — 2×N requests and −25%
   wire vs today's single batched base64 POST; HTTP/2 + concurrency + free
   content-addressed dedupe close the gap, and the source leg (tar.gz, 1 blob)
   is a single-request push either way.
6. **Spine observation (not OCI):** after warming **more than 128 URLs**
   (capacity of the verified-bytes cache), a first `hookHandler` call on an
   evicted URL through the network path intermittently served a **0-byte 200**
   (retried call returns verified bytes; compile then passes). Not reproducible
   registry-free ([`capacity-repro.ts`](./prototypes/oci-artifacts/src/debug/capacity-repro.ts)
   — clean 3/3 with data URLs), reproduced 3/3 through the registry fetch path.
   Production warms per-remote entry sets (≪128) and the hook contract says
   failures **throw** — so a 0-byte 200 would surface as an empty script. Filed
   as [#1938](https://github.com/everything-project/everything-dev/issues/1938);
   not a blocker for this verdict.

**Verdict: GO** — the three families fit, digests line up without a parallel
record, read overhead is 2 fixed requests, the boot seam works with the repo's
real spine over the real dist bytes, the client is 230 owned lines, and GHCR's
auth/retention/cost story holds at fleet scale. The GHCR push/pull leg rides
ticket 18's first migration push (see above); nothing in the current data
suggests it will contradict the local evidence.

### What this deletes or shrinks (ticket 18's scope)

- `apps/upload/` — the upload app, its S3/memory clients, auth surface, Docker
  image, and Railway deploy (its **contract's** diff/dedup semantics move into
  the push path as content-addressed no-ops).
- `packages/everything-dev/src/services/deploy/storage.ts`'s base64 batching
  and its request-shape tuning (`BOS_MAX_BUNDLE_UPLOAD_BYTES`,
  `DEFAULT_MAX_FILES_PER_REQUEST`, the CDN-proxy-timeout dance).
- Version-dir bookkeeping (`versions/<16-hex>` naming, write-once 409 logic,
  `x-amz-meta-sri` metadata reads) — content addressing does it.
- Ticket 10's blob store + list API scope — the source-of-record shrinks to the
  **authority layer** (who owns which pointer), since storage is now the
  registry's problem.
- Ticket 11's builder upload path — a builder pushes to the registry with one
  credential, like CI already does for the image.

### What stays ours regardless

FastKV and the signed config (ownership + the live pointer), verification at
load (ADR 0046 spine — it reads the config's SRI map instead of a parallel
record), manifest attribution, and the browser plane being host-served.

## Follow-ups

1. GHCR leg of the spike (pending credentials) — fill the pending rows, then
   ticket 17 closes with the verdict confirmed or re-opened.
2. The 0-byte-200 hook observation → separate issue with
   `capacity-repro.ts` as the starting repro.
3. If ticket 18 proceeds: the registry client graduates from the prototype into
   `packages/everything-dev` (deploy/registry push side), reusing
   `deploy/image.ts`'s existing pull-side token flow and `parseRegistryRef`.
