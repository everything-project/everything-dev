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
# Follow prompts to select packages and describe changes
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
- `deploy.yml` is the train: gate → owed-work (the release decision, read from the npm
  registry and the FastKV pointer) → regression (release legs only) → npm (only when
  owed, only after the regression is green) → image (pushed before anything is
  published) → `bos deploy --smoke` → post-train invariant → skill-drift dispatch. The
  stage-by-stage account is "The single train" in `.github/workflows/README.md`.
  Recovery is re-dispatch from `HEAD`; every leg is idempotent.
- **Prerelease mode never consumes changesets.** While `.changeset/pre.json` is active,
  pending changesets roll into each rc (hundreds may sit in `.changeset/` — expected);
  they are consumed only when the stable release exits pre mode. Between version-PR
  merges, deploys run `main` code under the released `frameworkVersion`: the deploy
  classifies as non-release and no manifest keys or version image tags move.
- **Image tags** mirror `computeImageTags`/`conditionImageTags` in
  `packages/everything-dev/src/services/deploy/image.ts`: on release legs `latest` is
  held during prereleases (so `:latest` keeps serving the last stable image) and `:rc`
  tracks the prerelease train; non-release deploys push the `sha-<short>` tag alone, so
  version tags stay append-only.
- **Deploy's preflight npm gate** waits for a missing version to reach npm (bounded,
  15-minute budget) instead of refusing in the registry-propagation window; a timeout
  keeps the fail-loud ship-ahead-of-registry refusal.
- **Smoke before promote:** `bos deploy --smoke` boots the pinned image identity-driven
  against the just-published config (health/SSR/OpenAPI, in-image `mf check`, the
  platform-manifest self-description) and only a green smoke promotes to Railway
  (pull-only, image-backed; the train repoints the service to `ref@sha256:<digest>` —
  a workspace-scoped `RAILWAY_API_TOKEN` is required, ADR 0021). A red smoke rolls the
  config back to the previous FastKV snapshot before failing, so the
  new-config/old-image window never survives the run. Nothing is committed back — the
  runtime fetches the published config from FastKV. Without a pre-pushed digest (local
  runs) `bos deploy` still builds and pushes the image itself when docker is available.
- **Generated child repos** have a simpler flow: their CI runs `bos deploy`; the image
  ref derives from the platform release manifest (`release:`), the Railway leg repoints
  the service to that pin and redeploys, and the smoke gate boots the pinned digest
  when the consumer-deploy `smoke` input is set.
