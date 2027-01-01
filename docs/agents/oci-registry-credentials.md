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

- **zot** — single OCI-native container, no database.
- **Storage: an R2 bucket** (S3-compatible driver). Zero egress: the node
  plane's pulls (builder, snapshot boots, spine warming) move bytes for free.
- **Runs on Railway now; Fly rides #1637.** One service, one bucket.

## Credentials

| Value | Dev (platform `.env`) | Production (deploy train) |
|---|---|---|
| `BOS_OCI_REGISTRY` | zot URL, e.g. `https://registry.internal.everything.dev` | Railway env var |
| `BOS_OCI_USER` | platform registry identity | Railway env var |
| `BOS_OCI_TOKEN` | platform registry credential | Railway env var |

The existing client gate (`readOciEnv`) consumes exactly these — no code
change, only values. Credential rotation is a zot auth-config update (htpasswd
entry or OIDC client) plus the env var; deploys mint nothing (there is no
third-party token service to call — the brokered model is: everything.dev
session in, platform credential out, and the registry itself is ours).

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
