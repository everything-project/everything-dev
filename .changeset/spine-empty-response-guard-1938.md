---
"every-plugin": patch
---

The integrity spine refuses a 0-byte 200 (#1938): an empty verified response is treated as an integrity mismatch — falling back to last-known-good bundle-cache bytes, or failing loud — so a raced keep-alive read (observed after warming past the verified-cache capacity of 128) can never hand MF's `vm.Script` loader an empty script as a 200 body.
