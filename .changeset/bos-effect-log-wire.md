---
"everything-dev": minor
---

`Effect.log*` joins the dev log pipeline (#1576): a `Logger` layer is installed at the CLI root (`CliLive`) and every-plugin's runtime root, so orchestrator and handler `Effect.log*` become level-gated and filed into `.bos/logs` like child output instead of printing beside the spinner. During `bos dev` boot, warnings still print immediately but are buffered for the session file; infos are hidden by default exactly as before. The two `[DEBUG …]` diagnostics logged at ERROR severity (`session.ts`, `boot.ts`) become `Effect.logDebug` gated by the level system — the `DEBUG=1`-string gates are gone, and `--log-level debug` (or `BOS_LOG_LEVEL`/`DEBUG`) reaches them. The `--log-level` flag now also drives the session tail's pipeline level, matching the flag's documented contract. The shared wire state lives in every-plugin's new `every-plugin/log-wire` subpath so the CLI, plugin-runtime, and future host roots share one sink.
