---
"everything-dev": minor
---

New `everything-dev/crypto` subpath: the sealed-box cipher (HKDF-SHA256 → AES-256-GCM) consolidates from four drifting copies (plugins/auth, the api shell, agent-connect's grant vault, better-near-auth utils) onto one implementation in `better-near-auth/crypto`, re-exported here as the single import surface (#1853). Wire formats are frozen — sealed values at rest decrypt unchanged.

- `createSealedBox(salt, secret)` — the proven custody-wallet/onboarding-code cipher (`iv.ciphertext` base64url payload, malformed-ciphertext rejection), byte-identical to the auth plugin's copy.
- `createSealedByteBox(salt, secret)` — the raw-byte framing (iv transported separately) that agent-connect's vault and better-near-auth's `encryptPrivateKey`/`decryptPrivateKey` are built on.
- `bytesToBase64` / `base64ToBytes` codecs.
- `parseNamespaceScope` is now exported from `everything-dev/api` (the strict copy — empty account/gateway strings are unscooped). The api shell's lenient variant drifted and is gone; a blank scope can never match a real namespace, so no compare site changes behavior.
- `isUniqueViolation` (bounded SQLSTATE-23505 cause-chain walk) is now public from `better-near-auth` and replaces the auth plugin's unbounded-recursive local copy.
