# OCI registry credentials — GitHub App, minted at deploy time

How the deploy train authenticates pushes to the OCI registry (GHCR today).
Plan 126's addendum D2/D3: users never see a GitHub credential; the platform
pushes with its own identity, minted short-lived at deploy time.

## Why a GitHub App (and not a PAT)

An installation access token is minted per deploy run and expires in **10
minutes**, scoped to `organization_packages: write`. The only standing secret
is the app's private key — and GitHub holds the other half of that trust. A
PAT, by contrast, is a static credential with a broad blast radius and manual
rotation. D3's rule is unaffected: this app never authenticates a *user*.

## Setup (org admin, once)

1. **Create the app** — Org Settings → Developer settings → GitHub Apps →
   New GitHub App.
   - Name: `everything-dev-artifact-pusher`
   - Webhook: **Active: off**
   - Permissions: **Organization → Packages → Read and write** (nothing else)
   - No callback URL, no "Request user authorization"
2. **Install it** on the `everything-project` org. No repository selection
   needed — the org packages permission is what grants the registry namespace.
3. **Generate the private key** (app settings → Private keys). Note the
   **App ID** and **Installation ID** (from the install URL's numeric suffix).
4. **Store the three values** — only these exist:

   | Value | Dev (platform `.env`) | Production (deploy train) |
   |---|---|---|
   | `BOS_GH_APP_ID` | `.env` | Railway env var |
   | `BOS_GH_INSTALLATION_ID` | `.env` | Railway env var |
   | `BOS_GH_APP_KEY` (the `.pem`, multiline) | `.env` | Railway env var |

   Never FastKV — the pointer layer stays secret-free by construction
   (plan 126 addendum D2). Rotation: generate a second key, swap the env var,
   delete the old key — no deploy needed, the key is read at mint time.

## Minting flow

```
mintRegistryToken():
  jwt   = RS256-sign({ iss: BOS_GH_APP_ID, iat: now-60s, exp: now+10min }, BOS_GH_APP_KEY)
  POST  https://api.github.com/app/installations/{BOS_GH_INSTALLATION_ID}/access_tokens
        Authorization: Bearer <jwt>
        { permissions: { organization_packages: "write" } }
  → installation token (10-minute expiry)
  use as the password in the ghcr Bearer handshake (user = the app slug)
```

Implementation: `OciClient` accepts a `tokenProvider` — a cached mint that
re-fires lazily on expiry or 401. **Never mint per push**: a 10k-app release
wave outlives one token (plan 126 addendum D10), and JWT signing is the
expensive step. One mint per wave, refreshed on expiry.

## Failure semantics during the migration

- **Digest mismatch** between the legacy path and the registry leg → the
  deploy fails, always. That is corruption, not an outage.
- **Registry unavailable / throttled** → the deploy proceeds with a warning
  note while step 1 reads from the legacy path; flips to hard-required when
  the read path switches (ticket 18 step 2), and the knob retires with the
  upload app's deletion (step 5).
