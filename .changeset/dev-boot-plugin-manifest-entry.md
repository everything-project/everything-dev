---
"everything-dev": patch
"every-plugin": patch
---

Fix the dev boot failure that made `bos dev` unreachable, and make every waiting failure name what it was waiting for.

The host loaded every plugin's node container from `<url>/remoteEntry.js` — a name only a dev *browser* build serves. A node container's dev build emits `remoteEntry.<hash>.js` plus `mf-manifest.json`, and dev slot configs carry the manifest as a relative `/mf-manifest.json` path while the port pass rewrites only the url, so every plugin's readiness poll ran out its full 120s budget and `:3000` never listened. Plugins now load and probe through the stamped `entryUrl` (pinned releases, unchanged) or the container manifest (everything else, relative entries joined against the remote url), which is the artifact every slot actually serves; the port pass re-derives each local slot's `entry` alongside its `url`; and plugin-UI builder units are stamped as dev children (`BOS_DEV_SERVER=1`) so they emit the fixed dev entry names the SSR compose polls — a cold boot no longer burns a 120s SSR-recovery wait per plugin UI (host ready 2m7s → 7.6s).

Diagnostics: a readiness deadline names the probe URL and the last answer it saw (HTTP status, connection refused, timeout) instead of only "Readiness deadline exceeded"; the plugin poll's in-flight line names the URL too; and the local host unit's deadline (150s) sits above the plugin readiness budget (120s) so the host's own plugin error prints instead of being replaced by the generic "gave up". `pnpm run typecheck` and `pnpm run lint:effect` verify the Effect toolchain patch first and fail with the `pnpm install && pnpm run prepare` remedy, instead of surfacing phantom type errors or `Unknown plugin: 'effecttsgo'`.
