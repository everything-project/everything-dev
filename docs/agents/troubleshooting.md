# Troubleshooting

Extracted from `AGENTS.md` — the failure modes and their fixes. `bos status` is the
first call for any of these.

**Process won't start:**

```bash
bos kill        # Kill all tracked processes
pnpm run setup  # Ensure dependencies and toolchain
pnpm run dev    # Restart
```

**Module Federation errors:**

- Check the config URLs (authored config / FastKV) are accessible
- Verify shared dependency versions match in package.json
- Clear the browser cache

**Browser regression tests fail on route behavior (a bounce to sign-in, a redirect, a
404, "who owns this route?"):**

Read [the composition map](composition-map.md) **first** — the failure message
attributes itself by route id and mount (`/deploys (_public/deploys, mount public): …`),
and both facts come from `.bos/generated/composition-map.json` (regenerate with `bos types
gen`). Compare the map's mount against the route's `beforeLoad` gate: the recurring cause
is a mismatch — a route mounted under a public layout but gated `requireSession`, which
the explorer's public-route expectations treat as a failure. Route owners live in the core
ui **or** `plugins/<id>/ui/src/routes/`, so a grep over `ui/src` alone can come back empty.

**Plugin fails to load with `ModuleFederationError` / `__webpack_modules__[e].call`:**

- The plugin's deployed `mf-manifest.json` may report a `metaData.pluginVersion` older
  than the host's. Each plugin bundle is built against a specific `@module-federation/runtime`; the host and each plugin must agree on that version, and the plugin's bundle must provide every `shared[]` dependency the host requires (`requiredVersion: ^X.Y.Z`).
- Run `bos mf check` to see which plugin is behind. Redeploy it via
  `cd plugins/<key> && bos plugin publish <key>` (the same train as `bos deploy`, scoped
  to the one plugin: preflight → build → upload → version-manifest pin → FastKV
  publish; or `bos deploy` from the repo root), then re-run `bos mf check`.
- See the `everything-dev#publish-sync` skill for the full failure mode and the
  recovery workflow.

**Database issues:**

```bash
pnpm run db:push     # Push schema changes (needs a postgres:// URL)
bos db studio        # Open Drizzle Studio
```

**API not responding:** check `bos ps` to see if the API process is running; check
`.bos/logs/api.log` for errors.

**UI not loading:** verify the host is running (`bos ps`), check the browser console for
Module Federation errors, clear the browser cache and retry.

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

See `tests/regression/browser/specs/settings-api-keys.spec.ts` for examples.

## Environment

- `bos.app.ts` — the authored runtime configuration (committed)
- `.env` — optional. Secrets only (see `.env.example`); the zero-config defaults need none.

Key ports: 3003 — UI dev server, 3001 — API dev server.
