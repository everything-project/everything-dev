---
"everything-dev": patch
---

`bos dev` gains two operator-facing flags and a more accurate log tail.

- **`bos dev --plan`** prints the unit plan as JSON — `unit`, `kind`, `owner`, `source`, `command`, `port`, `readiness`, `attached` — and exits without spawning anything, so a script can learn what a session would run before booting it (issue #1587).
- **`bos dev --no-attach <unit>`** (repeatable) mutes one unit on the on-screen tail; it still runs and the log file still records every line. A name is `host`, `ui`, `api`, `auth`, a plugin id (every unit it owns), or an exact key; an unmatched name fails the boot with the valid keys (issue #1585, the "what is shown" axis — `--only` / `--skip` are not in this release). The vestigial parent-side `BOS_DEV_STATIC=<keys>` reader is retired; the child-side `BOS_DEV_STATIC=1` is unchanged.
- **A stated severity is never downgraded.** The in-process host's `console.warn` lines now reach the tail at the default level instead of being classified as info; per-sink thresholds are explicit (file: everything, screen and export: the resolved `--log-level`). Identical consecutive lines from one unit fold into one run and leave as `line (xN)`; errors never fold. The category-specific `db ready` collapse is gone — `[Database]` startup lines now pass through as ordinary info events (issue #1583).
- **A force quit drains the log file before leaving**, so the last lines written before a second Ctrl-C reach disk (issue #1581).
- **The session view lists one row per named unit.** Build watchers and static ui servers fold into the row that owns them as annotations (`· ui :3011`, `· watch`) and lend it their status and build state; SERVICES sits above PLUGINS (issue #1586).
- **Handlers return notices; the CLI renders them.** `bos build` warnings and `bos smoke` outcome lines ride the result as `notices`. Mid-flight progress that must precede a blocking step (the login one-time code, `smoke: booting …`, upgrade's `Checking …`) stays as sanctioned prints, bounded by a new `lint:handler-prints` budget (issue #1635).
