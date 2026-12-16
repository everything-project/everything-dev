# Security operations

Extracted from `AGENTS.md`. The policy and reporting channel are [SECURITY.md](../../SECURITY.md);
this file is the operational detail — supply-chain defense, dependency rules, and CI
hygiene for anyone writing or reviewing workflows.

## Shared singleton trust model

Module Federation shares React, TanStack Query, TanStack Router, and Sonner as singletons
across remotes (ADR 0037 — the Toaster lives in the core ui, so remotes must resolve the
same sonner instance for their `toast()` calls to render). A compromise of these packages
affects all remotes simultaneously. Defense:

- **Catalog pinning** — versions are locked in the `pnpm-workspace.yaml` catalog. Bump
  versions deliberately, not reactively.
- **Renovate `minimumReleaseAge`** — 3 days general, 5 days for `@tanstack/*`.
  Malicious versions detected within hours are blocked from auto-merge.
- **Minor bumps never automerged** — supply chain attacks typically ship as minor
  version bumps. All minor updates require manual review.

## Dependency security

- **Renovate** manages dependency updates for this parent repo (not Dependabot).
  Config: `.github/renovate.json`. New generated child repos do not scaffold that
  config by default.
- **`--ignore-scripts`** — all CI workflows use `pnpm install --frozen-lockfile --ignore-scripts`.
  Lifecycle scripts (the TanStack attack vector) never execute during install.
- **Renovate `vulnerabilityAlerts`** — enabled in `.github/renovate.json`, opens PRs for
  dependencies with known vulnerabilities.
- **`pnpm audit`** runs in `ci.yml` on pull requests and manual dispatch. It fails the
  build on critical/high findings only when the `AUDIT_STRICT=true` GitHub secret is
  set; otherwise it emits a warning.
- **GitHub Actions pinned to commit SHAs** — all `uses:` references are SHA-pinned to
  prevent tag-hijacking attacks (e.g. tj-actions).

## Supply chain incidents and CI hygiene

If a dependency is compromised: the catalog pin protects every remote at once (one
version secures everything); a compromised remote is contained by updating its URL in
the authored config and publishing (no host rebuild); the published config is
auditable on chain (`apps/<account>/<gateway>/bos.config.json`); and remotes run in
separate processes, so a compromised UI dep cannot reach API database secrets or auth
keys. The reporting channel and the response policy are in [SECURITY.md](../../SECURITY.md).

When writing or reviewing a workflow: no `pull_request_target` (the "Pwn Request"
cache-poisoning pattern); secrets scoped to individual steps, not job-level env;
`id-token: write` only where explicitly needed; `permissions:` set to the minimum on
every workflow.
