---
"everything-dev": patch
---

`bos login` uses a server-held delegate key when the site offers one (#1841 layer C): the device code response drives a `/device/delegate-key/start` call, the returned public key replaces the CLI-generated one in the approval URL, and after the session is claimed the CLI binds the key to the approved account via `/device/delegate-key/bind`. Sites without the endpoints fall back to the CLI-generated keypair, so the flow stays skew-safe both ways.
