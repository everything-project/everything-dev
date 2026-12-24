/**
 * The sealed-box cipher — HKDF-SHA256 → AES-256-GCM. Canonical home for the
 * copy that existed four times with drift (this package's utils, the auth
 * plugin, the api shell, agent-connect's grant vault); `everything-dev/crypto`
 * re-exports it as the single import surface. #1853
 */
export interface SealedBox {
  seal(plaintext: string): Promise<string>;
  open(sealed: string): Promise<string>;
}

export interface SealedBytes {
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: Uint8Array<ArrayBuffer>;
}

export function bytesToBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function base64UrlToBytes(base64url: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(base64url, "base64url"));
}

async function deriveAesKey(salt: string, secret: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HKDF" },
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode(salt),
      info: new Uint8Array(0),
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Raw-byte framing for consumers that transport the iv separately from the
 * ciphertext (the string framing's `iv.ciphertext` payload is built on this).
 */
export function createSealedByteBox(
  salt: string,
  secret: string,
): {
  seal(plaintext: Uint8Array<ArrayBuffer>): Promise<SealedBytes>;
  open(sealed: SealedBytes): Promise<Uint8Array<ArrayBuffer>>;
} {
  const key = deriveAesKey(salt, secret);
  return {
    async seal(plaintext) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key, plaintext);
      return { iv, ciphertext: new Uint8Array(encrypted) };
    },
    async open({ iv, ciphertext }) {
      const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await key, ciphertext);
      return new Uint8Array(decrypted);
    },
  };
}

export function createSealedBox(salt: string, secret: string): SealedBox {
  const box = createSealedByteBox(salt, secret);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return {
    async seal(plaintext) {
      const { iv, ciphertext } = await box.seal(encoder.encode(plaintext));
      return `${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}`;
    },
    async open(sealed) {
      const [iv, encrypted] = sealed.split(".");
      if (!iv || !encrypted) {
        throw new Error("Malformed sealed box ciphertext");
      }
      return decoder.decode(
        await box.open({ iv: base64UrlToBytes(iv), ciphertext: base64UrlToBytes(encrypted) }),
      );
    },
  };
}

export async function encryptPrivateKey(
  privateKey: Uint8Array,
  secret: string,
  salt?: string,
): Promise<{ encrypted: string; iv: string }> {
  const box = createSealedByteBox(salt ?? "better-near-auth-relayer", secret);
  const { ciphertext, iv } = await box.seal(privateKey as Uint8Array<ArrayBuffer>);
  return { encrypted: bytesToBase64(ciphertext), iv: bytesToBase64(iv) };
}

export async function decryptPrivateKey(
  encrypted: string,
  iv: string,
  secret: string,
  salt?: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const box = createSealedByteBox(salt ?? "better-near-auth-relayer", secret);
  return box.open({ iv: base64ToBytes(iv), ciphertext: base64ToBytes(encrypted) });
}
