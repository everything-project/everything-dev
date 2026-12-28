import { describe, expect, it } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  createSealedBox,
  createSealedByteBox,
} from "../../src/crypto";

const BOX_SALT = "spike-salt";
const OTHER_SALT = "different-salt";

describe("sealed box", () => {
  it("round-trips a plaintext", async () => {
    const box = createSealedBox(BOX_SALT, "test-secret");
    const sealed = await box.seal("wk_abc123");
    expect(sealed).not.toContain("wk_abc123");
    await expect(box.open(sealed)).resolves.toBe("wk_abc123");
  });

  it("rejects a seal from a different salt", async () => {
    const sealed = await createSealedBox(BOX_SALT, "test-secret").seal("wk_abc123");
    await expect(createSealedBox(OTHER_SALT, "test-secret").open(sealed)).rejects.toThrow();
  });

  it("rejects a wrong secret", async () => {
    const sealed = await createSealedBox(BOX_SALT, "test-secret").seal("wk_abc123");
    await expect(createSealedBox(BOX_SALT, "other-secret").open(sealed)).rejects.toThrow();
  });

  it("rejects malformed ciphertext", async () => {
    await expect(createSealedBox(BOX_SALT, "k").open("garbage")).rejects.toThrow(
      "Malformed sealed box ciphertext",
    );
    await expect(createSealedBox(BOX_SALT, "k").open(".")).rejects.toThrow(
      "Malformed sealed box ciphertext",
    );
  });

  it("seals in the frozen iv.ciphertext base64url wire format", async () => {
    const box = createSealedByteBox(BOX_SALT, "test-secret");
    const { iv, ciphertext } = await box.seal(new TextEncoder().encode("wk_abc123"));
    const manual = `${Buffer.from(iv).toString("base64url")}.${Buffer.from(ciphertext).toString("base64url")}`;
    await expect(createSealedBox(BOX_SALT, "test-secret").open(manual)).resolves.toBe("wk_abc123");
  });
});

describe("sealed byte box", () => {
  it("round-trips raw bytes with the iv transported separately", async () => {
    const box = createSealedByteBox(BOX_SALT, "test-secret");
    const plaintext = new TextEncoder().encode("grant-token-bytes");
    const sealed = await box.seal(plaintext);
    expect(sealed.iv.byteLength).toBe(12);
    expect(bytesToBase64(sealed.ciphertext)).not.toContain("grant-token-bytes");
    await expect(box.open(sealed)).resolves.toEqual(plaintext);
  });

  it("rejects bytes sealed under another salt", async () => {
    const sealed = await createSealedByteBox(BOX_SALT, "test-secret").seal(
      new TextEncoder().encode("grant-token-bytes"),
    );
    await expect(createSealedByteBox(OTHER_SALT, "test-secret").open(sealed)).rejects.toThrow();
  });
});

describe("base64 codecs", () => {
  it("round-trips bytes", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 255]);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
});
