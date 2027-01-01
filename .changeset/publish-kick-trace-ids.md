---
"everything-dev": minor
---

Publish→host advisory kick (#1828): after a confirmed `bos publish`, the CLI wakes a running dev host's snapshot watch for this workspace (`POST /__bos/kick`), so a publish becomes visible immediately instead of waiting on the 30s watch tick. Advisory only — the kick carries no bytes and never bypasses the watch's verification; the failure backoff and the poll floor are preserved (a kick landing on nothing degrades to the poll).

Trace ids (#1701): SSR adopts an inbound `x-request-id` (or mints one), the rendered page carries it as `<meta name="bos-request-id">`, browser dev-errors echo it back, and the session log stores it as `traceId`. `bos logs --trace <id>` filters all log events to one request's browser↔server chain.
