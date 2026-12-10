---
"everything-dev": patch
---

The smoke gate hydrates a composed plugin page (#1461)

`bos deploy --smoke` now closes the gap the everything.dev/docs incident slipped through: after the boot surface checks pass, the gate loads one plugin-owned route from the booted image in headless Chromium and fails on the client-compose failure class — `remote module … is not in the runtime compose payload` (the rc.46 mixed-generation signature), malformed compose payloads, server-resolved empties, digest-parity warnings, and the degraded-compose / core-only fallback markers, collected from page errors, console errors/warnings, and the hydrate bootstrap's `__CLIENT_PROGRESS__` feed. The route is never hardcoded: it is discovered from the deploy under test's own `ui.compose` payload as served in the document (the same record the client compose consumes), preferring public-mount routes. The leg is bounded — one route, one page load, one 60s deadline — and skips loudly with the reason when the deployment composes no plugin UI or when Playwright/Chromium is unavailable on the host (browsers are never downloaded at smoke time); under `--require-smoke` the environmental skips go red, matching the docker-probe strictness. Suites can inject a fake browser through `SmokeOptions.hydrationBrowser`.
