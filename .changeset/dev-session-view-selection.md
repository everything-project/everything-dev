---
"everything-dev": minor
---

The dev session view is append-only by default (#1588): unit rows and logs flow into scrollback with one pinned status line, so small terminals never silently clip and Ctrl-C leaves usable history. The full-screen TUI moves behind `BOS_DEV_ALT_SCREEN=1`.

New unit-selection axes (#1585): `bos dev --only <units>` runs just the named units (plus the host and the named units' derived siblings), `--skip <units>` excludes them, and `--no-attach` shows status without rendering unit logs into the view. Names accept map keys (`plugin:registry`) or owner names (`registry`). Unknown names fail loud; skipping the host is a loud notice, not a session without a server.
