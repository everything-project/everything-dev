---
"everything-dev": patch
---

The dev-plane browser-error beacon captures a bounded stack (`error.stack`, capped lines and chars) alongside the signature, `POST /composition-events` carries the optional stack through the SSE frame, and the `bos dev` console renders it as indented continuation lines under the `[browser]` signature line. A beacon without a stack renders exactly as before; the client-event counters feeding `/.well-known/version` are unchanged (#1515).
