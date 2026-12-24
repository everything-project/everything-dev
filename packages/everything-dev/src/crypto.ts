/**
 * The sealed-box cipher's single import surface. The canonical implementation
 * lives in `better-near-auth/crypto` (this package's dependency — the deepest
 * in-repo home, so every consumer imports downward); four drifting copies
 * (plugins/auth, the api shell, agent-connect's grant vault, better-near-auth
 * utils) folded here in #1853. The wire formats are frozen: existing sealed
 * values at rest decrypt unchanged.
 */
export {
  base64ToBytes,
  bytesToBase64,
  createSealedBox,
  createSealedByteBox,
  type SealedBox,
  type SealedBytes,
} from "better-near-auth/crypto";
