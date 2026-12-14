---
"everything-dev": minor
---

`bos types gen` pins a call-only attachment's contract types through its locator's target entry digest: the runtime entry carries `contractDigest`, and generated types load through the pinned contract origin instead of the moving `contractUrl`. A locator whose target entry carries a malformed digest fails resolution instead of dropping the pin.
