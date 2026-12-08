---
"every-plugin": patch
---

`build.config.ts` externals accept RegExp entries alongside strings, matching the shapes rspack itself accepts. The upload service uses this to keep the `everything-dev/*` scope (including the `everything-dev/db` shared singleton's fallback loader) as a runtime require instead of a build-time fallback resolution that needs `everything-dev`'s dist built first — the same treatment the core ui and host builds already give the scope (ADR 0070).
