# Tenant registry credentials — zot, platform-held

How the deploy train authenticates pushes to the tenant registry (zot over R2,
plan 126 addendum D9). D2's rule: users never see a registry credential —
`bos deploy` authenticates to everything.dev (NEAR SIWN / `x-api-key`) and the
platform pushes with its own identity.

## No GitHub, no GitHub App

Tenants touch no GitHub anything. The earlier design (GitHub App installation
tokens minted at deploy time) was specific to GHCR and is dropped with it.
GHCR keeps only its existing role — the platform's own CI container images —
unchanged from today.

## The registry and its storage

- **zot** as a Cloudflare Container (`Zot` in `infra/alchemy.run.ts`),
  fronted by the `ZotRegistry` proxying Worker.
- **Storage: the `everything-oci-artifacts` R2 bucket** (same account;
  zero egress in every direction). The bucket-scoped R2 S3 credential is
  baked into the image config (`infra/zot/config.json`, gitignored).

## Credentials

| Value | Dev (platform `.env`) | Production (deploy train) |
|---|---|---|
| `BOS_OCI_REGISTRY` | `https://everythingdev-zotregistry-live4hzdchzq65bgp4hvbbtrcdft.elliot-c59.workers.dev` — **the live registry** (a `oci.everything.dev` custom domain is pending two dashboard clicks: DNS AAAA `oci` → `100::` proxied + worker route `oci.everything.dev/*`) | deploy train env var (Railway) + local `.env` |
| `BOS_OCI_USER` | `platform` | same |
| `BOS_OCI_TOKEN` | the htpasswd password (bcrypt hash lives in `infra/zot/htpasswd`) | same |

The existing client gate (`readOciEnv`) consumes exactly these — no code
change, only values. Credential rotation: regenerate the htpasswd line, edit `infra/zot/htpasswd`,
`alchemy deploy` (image rebuild), update the env var. There is no third-party
token service to call — the brokered model is: everything.dev session in,
platform credential out, and the registry itself is ours.

Namespace per tenant (`<account>/<workspace>`) is enforced by the authority
layer (ticket 10) plus the store's coordinate validation — zot's
per-repository authorization is the second wall.

## Retention and GC

zot's tag-retention policies implement the anchoring scheme (plan 126 addendum
D4/D6): live deploy records anchor their version-dir tags; superseded releases
sweep on TTL. The GC drill (merge gate) models these policies against a live
deploy record set; the sweeper remains responsible for anything the policies
don't cover.

## Failure semantics during the migration

- **Digest mismatch** between the legacy path and the registry leg → the
  deploy fails, always. That is corruption, not an outage.
- **Registry unavailable / throttled** → the deploy proceeds with a warning
  note while step 1 reads from the legacy path; flips to hard-required when
  the read path switches (step 2), and the knob retires with the upload app's
  deletion (step 5).
