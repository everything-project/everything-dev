---
"every-plugin": minor
---

`Logging.emit` — a non-Effect funnel into the logging system. Resolution and host middleware code that lives outside Effect's runtime (config fallbacks, auth session-resolution failures) now flows through the same sink/capture/console path as `Effect.log*` calls, so attached dev-session sinks receive them as structured events instead of raw `console.warn` output. The no-sink fallback keeps the console behaviour (warn-level lines print prefixed).
