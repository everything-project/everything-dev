---
"every-plugin": patch
---

Pinned remote entries now run the bytes that passed their integrity check (#1553). The `entry-integrity` runtime plugin's `loadEntry` hook evaluates the verified bytes and returns the container — MF's truthy hook contract replaces its own fetch entirely, so a server serving pinned bytes to one request and different bytes to the next gets past neither (the swapped copy is never fetched, and the entry is fetched exactly once). The eval replicates MF's node `createScriptNode` contract (wrapped-Function vm script, process-cwd-anchored require, URL-derived `__dirname`/`__filename`) and is exported as `evalEntrySource`.

"everything-dev": patch
---

`verifySriForUrl` → `fetchVerifiedEntryText`: the deploy integrity fetch returns the verified source text instead of discarding it, so the host's SSR loader can hand the exact verified bytes to its federation plugin for evaluation (#1553).
