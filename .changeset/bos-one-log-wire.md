---
"everything-dev": minor
---

One log wire (#1577): `.bos/logs/dev-*.log` files persist one JSON `LogEvent` per line instead of pre-rendered text, `LogEvent` grows `kind` (`"unit" | "bos" | "host" | "browser"`), optional `stack` and `url`, and one module (`services/dev/log-format.ts`) owns every rendering via `formatEvent(event, { surface: "terminal" | "file" | "ci" })`. `bos logs --service` filters parsed events — the regex re-parse of the rendered text is deleted. Under `GITHUB_ACTIONS`, the non-interactive session view emits `::group::<unit>` around each one-shot builder's output and `::error file=,line=::` for build diagnostics; nothing of the kind outside CI. Pre-wire text log files stay readable: the reader accepts both generations for the pruning window.
