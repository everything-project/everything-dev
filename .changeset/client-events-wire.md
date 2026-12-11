---
"everything-dev": minor
---

Add the client-event emitter (`ui/client-events`): hydrate/compose/facade failures beacon a sampled, allowlisted `{ type, route, signature }` to `POST /composition-events` — the write half of the composition-events resource (ADR 0073). No message text, no stack, no retries; three events per type per page session. The host bounds counters per boot and surfaces the tally on `/.well-known/version`, where a positive hard-error count reads `client-events-degraded` in the convergence verdict.
