---
"better-near-auth": minor
---

New `better-near-auth/crypto` subpath: the canonical sealed-box cipher home (HKDF-SHA256 → AES-256-GCM) — `createSealedBox` (the `iv.ciphertext` base64url string framing), `createSealedByteBox` (raw bytes, iv transported separately), the base64 codecs, and the existing `encryptPrivateKey`/`decryptPrivateKey` (unchanged signatures, wire formats, and relayer default salt) move here from `src/utils.ts` (#1853). `isUniqueViolation` is now exported from the main entry.
