---
"everything-dev": patch
---

The SSR gates accept a pinned remote ui's pin-derived SSR coordinates. `sessionSsrEnabled` and the host's `ssrEntryResolvable` checked only the authored `ssr` base URL — a field forced-remote resolution never populates — so a session consuming a released composition (`--ui remote`, the backcompat plane's shape) served the CSR shell even though the pin's version manifest declares a published ssr build that resolution stamps as `ssrEntryUrl` + `ssrIntegrity`. Both gates now accept `ssrEntryUrl && ssrIntegrity` (integrity required — the loader refuses an unverified SSR entry), mirroring the tenant rule (`hasSsrPin`). The remote-ui CSR startup notice is computed from the ui slot's pin state instead of the source alone, so a pinned remote session no longer announces "renders client-side (CSR)" while serving composed SSR documents. The base-config `ssrAllowed` answers in `resolveRequestRuntime` reuse `hasSsrPin` for the same reason.
