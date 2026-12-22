---
"everything-dev": patch
---

`bos dev` gets a machine-readable plan, a more accurate log tail and a view with one row per named unit.

- **`bos dev --plan`** prints the unit plan as JSON — `unit`, `kind`, `owner`, `source`, `command`, `port`, `readiness` — on stdout and exits without spawning anything. It skips the dependency sync, install, build and `.env` refresh, so a script can learn what a session would run in seconds.
- **Stdout is a command's result and nothing else.** The phase progress `bos dev` prints while it works ("Building…", "Finding available ports…") now goes to stderr when output is captured, the way `cargo` and `docker build` treat build progress. On a TTY the spinner is unchanged.
- **A stated severity is never downgraded.** The in-process host's `console.warn` lines now reach the tail at the default level instead of being classified as info; per-sink thresholds are explicit (file: everything, screen and export: the resolved `--log-level`). Identical consecutive lines from one unit fold into one run and leave as `line (xN)`; errors never fold. The category-specific `db ready` collapse is gone — `[Database]` startup lines now pass through as ordinary info events.
- **A force quit drains the log file before leaving**, so the last lines written before a second Ctrl-C reach disk.
- **The session view lists one row per named unit.** Build watchers and static ui servers fold into the row that owns them as annotations (`· ui :3011`, `· watch`) and lend it their status and worst build state; SERVICES sits above PLUGINS.
- **Handlers return notices; the CLI renders them.** `bos build` warnings and `bos smoke` outcome lines ride the result as `notices`. Mid-flight progress that must precede a blocking step (the login one-time code, `smoke: booting …`, upgrade's `Checking …`) stays as sanctioned prints, bounded by a new `lint:handler-prints` budget.
