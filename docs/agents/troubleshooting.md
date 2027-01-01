# Troubleshooting

Extracted from `AGENTS.md` — the failure modes and their fixes. `bos doctor` is the
first call for a broken dev session; `bos status` for release questions.

**Process won't start:**

```bash
bos kill        # Kill all tracked processes
pnpm run setup  # Ensure dependencies and toolchain
pnpm run dev    # Restart
```

**Module Federation errors:** config URLs (authored / FastKV) accessible, shared
dependency versions match in package.json, browser cache cleared.

**Browser regression tests fail on route behavior (a bounce to sign-in, a redirect, a
404, "who owns this route?"):**

Read [the composition map](composition-map.md) **first** — the failure message
attributes itself by route id and mount (`/deploys (_public/deploys, mount public): …`),
and both facts come from `.bos/generated/composition-map.json` (regenerate with `bos check --leg manifest`). Compare the map's mount against the route's `beforeLoad` gate: the recurring cause
is a mismatch — a route mounted under a public layout but gated `requireSession`, which
the explorer's public-route expectations treat as a failure. Route owners live in the core
ui **or** `plugins/<id>/ui/src/routes/`, so a grep over `ui/src` alone can come back empty.

**Plugin fails to load with `ModuleFederationError` / `__webpack_modules__[e].call`:**

- The plugin's deployed `mf-manifest.json` may report a `metaData.pluginVersion` older
  than the host's. Each plugin bundle is built against a specific `@module-federation/runtime`; the host and each plugin must agree on that version, and the plugin's bundle must provide every `shared[]` dependency the host requires (`requiredVersion: ^X.Y.Z`).
- Run `bos check --leg composition` to see which plugin is behind. Redeploy it via
  `cd plugins/<key> && bos plugin publish <key>` (the same train as `bos deploy`, scoped
  to the one plugin: preflight → build → upload → version-manifest pin → FastKV
  publish; or `bos deploy` from the repo root), then re-run `bos check --leg composition`.
- See the `everything-dev#publish-sync` skill for the full failure mode and the
  recovery workflow.

**Database issues:**

```bash
pnpm run db:push     # Push schema changes (needs a postgres:// URL)
bos db studio        # Open Drizzle Studio
```

**API not responding:** `bos doctor` (session, serving verdict, errors); `bos logs` for the wire.

**UI not loading:** `bos doctor --browser` (does route content mount, or only the CSR
fallback?), then `bos ps`, the browser console, a cache clear.

**Type errors:** run `pnpm run typecheck`. Effect-rule diagnostics (floating effects,
tag Self mismatches, …) come from `pnpm run lint:effect` — run it when `tsc` is clean
but Effect lint flags something. Ensure `api/src/contract.ts` is in sync with UI usage.

## Browser regression tests

**Timeouts on `page.waitForURL` after clicking a `<Link>`:** TanStack Router uses
client-side navigation (`history.pushState`). `page.waitForURL` defaults to
`waitUntil: "load"`, which never fires for client-side nav and produces a 10 s
`TimeoutError` even though the URL already matches. Always pass
`{ waitUntil: "commit" }` (or `{ waitUntil: "domcontentloaded" }`) when waiting for a
route change triggered by a TanStack `<Link>` click.

**Breaks when interface text changes:** prefer `data-testid` over
`getByRole("heading", { name: ... })` / `getByText("...")` selectors for interface text
(page headings, buttons, links in nav/sidebar/forms). The convention:

- `<PageHeader headerTestId="<page>.heading">` — page h1 region
- `<SectionHeader sectionTestId="<section>">` — section h2 region
- Interactives: `data-testid="<area>-<purpose>"` (e.g., `settings-tab-api-keys`,
  `near.signin-button`, `account.signout-menuitem`, `sidebar-nav-my-node`).

See `tests/regression/browser/specs/api-key-auth.spec.ts` for examples.

## Nightly triage

The T2 nightly planes fail independently and repeat the same few ways — check this list
before treating a red run as a new regression, and update it when a mode is fixed:

- **A green unit plane does not mean backcompat passed.** The leg runs only when the
  inter-release window is aligned (`tests/regression/lib/backcompat-window.mjs`); a
  misaligned window exits 2 and CI converts that into a skip. The window closes each time a
  `chore: version packages (rc)` PR publishes, so red nights return right after every
  version-PR merge.
- **Backcompat red on SSR-content assertions** (`TestBootSurface/root`,
  `TestProfileMetadata`): by design, not a regression. Backcompat pins a remote ui, and
  remote ui sessions serve the client shell (CSR) — the boot warn says so. The HTTP
  suite's SSR-content assertions gate on `ssrMode()`; they must never assert SSR'd
  markup in a mode that serves the shell.
- **Start plane red at boot** (`stack never became healthy` → `host never became
  healthy`): read the container log tail in the job output first — boot deaths print
  their cause there. The Dec-18 cluster was the orphan guard treating container ppid 1
  (the live entrypoint) as a dead parent; its fix PR carries the death-pipe + probe
  design.
- **Start plane red in Playwright** (`landing-see-prompt` click timeout): was the
  landing intro animation racing the click — fixed by #1709, which dismisses the intro.
- **Init lane red** (`root manifest and workspace yaml match the composition`):
  born-green drift between the scaffold template and the resolved composition; the
  Dec-17 cluster was fixed by the born-green series (#1759, #1777, #1778).

Planes are chained (`needs:`): a skipped Init lane usually means the unit plane failed —
check which planes ran before counting failures.

## Environment

- `bos.app.ts` — the authored runtime configuration (committed)
- `.env` — optional. Secrets only (see `.env.example`); the zero-config defaults need none.

Key ports: 3003 — UI dev server, 3001 — API dev server.
