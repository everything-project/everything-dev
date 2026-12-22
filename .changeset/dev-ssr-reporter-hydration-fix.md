---
"everything-dev": patch
---

Dev sessions stop failing hydration on every SSR'd page: the host's dev-error reporter script now carries a `data-bos-dev-error-reporter` marker, and the client bootstrap strips marked nodes before `hydrateRoot(document)` — the served head then matches the client tree, so no recoverable React #418 (tree regenerated on the client) fires on dev/backcompat SSR pages. The browser regression suite's hydration gate also recognizes minified React error-code links (`react.dev/errors/418|425`) so a production React build can no longer bypass `expectNoHydrationFailure`.
