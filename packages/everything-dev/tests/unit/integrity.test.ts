import { afterEach, describe, expect, it, vi } from "vitest";
import { computeSriHash, fetchVerifiedEntryText } from "../../src/services/deploy/integrity";

describe("integrity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects responses whose declared size exceeds the limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("small", {
          status: 200,
          headers: { "content-length": "32" },
        }),
      ),
    );

    await expect(
      fetchVerifiedEntryText("https://cdn.example.com/ui", "sha384-test", { maxBytes: 8 }),
    ).rejects.toThrow("exceeds max size");
  });

  it("rejects streamed responses that grow beyond the limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("123456789", {
          status: 200,
        }),
      ),
    );

    await expect(
      fetchVerifiedEntryText("https://cdn.example.com/ui", "sha384-test", { maxBytes: 8 }),
    ).rejects.toThrow("exceeds max size");
  });

  it("verifies integrity against an exact entry url when requested", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("router", {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const expected = computeSriHash("router");

    await expect(
      fetchVerifiedEntryText("https://cdn.example.com/remoteEntry.server.js", expected, {
        resolveEntryUrl: false,
      }),
    ).resolves.toBe("router");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://cdn.example.com/remoteEntry.server.js",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("rejects bytes that mismatch the pin — the caller never sees text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("tampered", {
          status: 200,
        }),
      ),
    );

    await expect(
      fetchVerifiedEntryText("https://cdn.example.com/remoteEntry.server.js", "sha384-honest", {
        resolveEntryUrl: false,
      }),
    ).rejects.toThrow("Integrity check failed");
  });
});
