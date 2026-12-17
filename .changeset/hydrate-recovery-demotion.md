---
"everything-dev": patch
---

Hydration stops surfacing React's concurrent-render recovery as an uncaught error. When a router redirect lands mid-hydration, TanStack Router throws during the interrupted pass and React recovers by synchronously re-rendering the root — React then reports that recovery through `window.reportError` as "Minified React error #520", which visitors see as a console crash and the clean-render browser gates count as a failure. The bootstrap now passes `onRecoverableError` to `hydrateRoot`: the recovery wrapper logs a warning (with its cause for debugging) instead of reporting, while real hydration mismatches (#418/#425) keep the default loud reporting.
