---
"everything-dev": patch
---

`bos dev` reports every knowable problem before the first spawn (#1344): five probes in the existing preflight gate — framework packages + their runtime deps resolve from the app root, each local plugin workspace has its dev/build scripts and tsx, declared secret names are checked against the merged env (names only, never values; DB URLs are env-sync-provided), shared singletons resolve per UI-building workspace, and a non-blocking notice when local plugin UIs run CSR. Port allocation is kernel-trusted (#1337): every candidate is dual-stack probed, stale registry claims reconcile in place, and a kernel-occupied port moves the block whether or not a claim names it — pinned ports still fail loud naming the holder and stacks.
