# The release train

Extracted from `AGENTS.md` — the changesets and release-flow reference. The day-to-day
rules stay in AGENTS.md; this file owns the stage-by-stage detail.

## Changesets

**When to add a changeset:**

- Any user-facing change (features, fixes, deprecations) to the publishable framework
  packages (`packages/*`)
- Breaking changes
- Skip for: docs-only changes, internal refactors, test-only changes

**Release-capture rule (#572):** a changeset written against `everything-dev` means "cut
a release including everything merged so far" — it is the release lever, not a
per-package changelog entry. Small changes ride continuous deploys and are swept up by
the next release. Private workspaces (`host`, `ui`, `api`, `plugins/*`) are
changesets-ignored and never version; a CI guard (`scripts/changeset-guard.mjs`) rejects
changesets naming only private workspaces.

**Children have no changesets.** `bos init` scaffolds no `.changeset/` and no
`version`/`release` scripts, and child package versions feed nothing mechanically — the
deploy pipeline is content-addressed end to end.

**Create changeset:**

```bash
pnpm run changeset
```

## Release flow — one train owns `main` (#575)

- `release.yml` has one role: on every push to `main` with pending changesets it
  opens or updates the `chore: version packages` PR. It never publishes.
- **The version PR is the release lever and merges by hand.** Merging it is an ordinary
  push to `main`, which the deploy train classifies as a release because npm owes the
  new version. Automation must not merge it: auto-merge with `GITHUB_TOKEN` performs
  the merge as `app/github-actions`, GitHub's event-recursion guard swallows that
  token's push events, and the release silently strands until an unrelated merge fires
  the workflow (the Nov-03 stranding). Parking a release = leaving the version PR
  unmerged.
- `deploy.yml` is the train: eligibility gate → release delta (every store: npm,
  pointer, the release's tag + assets) → regression → publish (per-surface
  `publishOwed`, after regression) → image → `bos deploy --smoke` → invariant →
  skill-drift dispatch. Stage detail: "The single train" in
  `.github/workflows/README.md`. Each store reconciles in its own leg (ADR 0078);
  recovery is re-dispatch from `HEAD` — idempotent, level-triggered, reruns complete
  partial releases.
- **Prerelease mode never consumes changesets.** While `.changeset/pre.json` is active,
  pending changesets roll into each rc; they are consumed only when the stable release
  exits pre mode. Between version-PR merges, deploys run `main` code under the
  released `frameworkVersion`: the deploy classifies as non-release and no manifest
  keys or version image tags move.
- **Image tags** mirror `computeImageTags`/`conditionImageTags` in
  `packages/everything-dev/src/services/deploy/image.ts`: on release legs `latest` is
  held during prereleases and `:rc` tracks the prerelease train; non-release deploys
  push the `sha-<short>` tag alone, so version tags stay append-only.
- **Registry metadata propagates eventually (ADR 0078).** Deploy's preflight npm gate
  waits out a missing version with a bounded 15-minute budget instead of refusing
  ship-ahead-of-registry; the canonical tag is cut before lock generation; lock
  generation retries with backoff; past a failure the next train's delta converges
  the missing tag/assets. The invariant verifies the release record with the rest, so
  a partial release never certifies green.
- **Smoke before promote:** `bos deploy --smoke` boots the pinned image identity-driven
  against the just-published config (health/SSR/OpenAPI, `mf check`) and only a green
  smoke promotes to Railway (pull-only, image-backed; the train repoints the service
  to `ref@sha256:<digest>` — a workspace-scoped `RAILWAY_API_TOKEN` is required,
  ADR 0021). A red smoke rolls the config back before failing, so the
  new-config/old-image window never survives the run. Nothing is committed back — the
  runtime fetches the published config from FastKV. Local runs without a pre-pushed
  digest build and push the image themselves when docker is available.
- **Generated child repos** have a simpler flow: their CI runs `bos deploy`; the image
  ref derives from the platform release manifest (`release:`), the Railway leg repoints
  the service to that pin and redeploys, and the smoke gate boots the pinned digest
  when the consumer-deploy `smoke` input is set.
