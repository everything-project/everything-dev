import { Effect, Exit } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProvenanceUnknown } from "../../src/integrity";
import { liveVerifiedFetch } from "../../src/remote-runtime/verified-fetch";

/**
 * The bounded-download cap (ADR 0036's decompression-stage mitigation) on
 * the one fetch path — a lying content-length cannot bypass it, because the
 * cap also applies to the streamed bytes. These retarget the
 * `verifySriForUrl` size-limit tests that predated the spine (plan 124): the
 * control moved into the seam's fetch, so its tests moved with it.
 */
describe("liveVerifiedFetch — the bounded-download cap", () => {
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

    const outcome = await Effect.runPromiseExit(
      liveVerifiedFetch(30_000, 8).fetch("https://cdn.example.com/ui"),
    );
    expect(Exit.isFailure(outcome)).toBe(true);
    if (Exit.isFailure(outcome)) {
      const error = outcome.cause as { failure?: ProvenanceUnknown };
      expect(String(error.failure?.message ?? outcome.cause)).toContain("fetch cap");
    }
  });

  it("rejects streamed responses that grow beyond the limit — content-length lies don't bypass", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("123456789", { status: 200 })));

    const outcome = await Effect.runPromiseExit(
      liveVerifiedFetch(30_000, 8).fetch("https://cdn.example.com/ui"),
    );
    expect(Exit.isFailure(outcome)).toBe(true);
    if (Exit.isFailure(outcome)) {
      const error = outcome.cause as { failure?: ProvenanceUnknown };
      expect(String(error.failure?.message ?? outcome.cause)).toContain("fetch cap");
    }
  });

  it("serves responses within the cap as a usable Response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("router", { status: 200 })));

    const res = await Effect.runPromise(
      liveVerifiedFetch(30_000, 8).fetch("https://cdn.example.com/ui"),
    );
    expect(await res.text()).toBe("router");
  });
});
