import { Effect } from "effect";
import { computeSri, ProvenanceUnknown } from "every-plugin/integrity";
import { describe, expect, it } from "vitest";

import {
  BundleCacheNone,
  type IntegritySpine,
  makeIntegritySpine,
  memoryPinLedger,
} from "../../src/remote-runtime";

/**
 * The plan's enforce-list hook-isolation guarantee: two nodes, one process —
 * pins never cross. Each spine owns its ledger; node A's pin makes node A's
 * hook serve verified bytes and leaves node B's hook untouched (pass-through),
 * so one node's pin can never authorize another node's fetches.
 */

const bodies = new Map<string, string>([
  ["https://cdn.example.com/remoteEntry.server.aaa.js", "node A's honest bytes"],
  ["https://cdn.example.com/remoteEntry.server.bbb.js", "shared bytes"],
  ["https://cdn.example.com/remoteEntry.server.ccc.js", "honest"],
]);

const spineFor = (): IntegritySpine["Service"] =>
  makeIntegritySpine({
    verifiedFetch: {
      fetch: (url) =>
        Effect.tryPromise({
          try: async () => {
            const body = bodies.get(url);
            if (body === undefined) {
              return new Response("not found", { status: 404 });
            }
            return new Response(body, {
              status: 200,
              headers: { "content-type": "text/javascript" },
            });
          },
          catch: (cause) =>
            new ProvenanceUnknown({ url, cause: `fetch failed for ${url}: ${String(cause)}` }),
        }),
    },
    cache: BundleCacheNone,
    ledger: memoryPinLedger(),
  });

describe("hook isolation — two nodes, one process, pins never cross", () => {
  it("a pin held by one node serves that node's fetches and leaves the other node untouched", async () => {
    const nodeA = spineFor();
    const nodeB = spineFor();
    const url = "https://cdn.example.com/remoteEntry.server.aaa.js";
    const digest = computeSri(bodies.get(url)!);

    await Effect.runPromise(nodeA.pin(url, digest));
    expect(nodeA.digestOf(url)).toBe(digest);
    expect(nodeB.digestOf(url)).toBeUndefined();

    const warmed = await nodeA.hookHandler(url, {});
    expect(warmed).toBeInstanceOf(Response);
    expect(await warmed?.text()).toBe(bodies.get(url));

    expect(nodeB.hookHandler(url, {})).toBeUndefined();
  });

  it("unpinning one node never touches the other's ledger", async () => {
    const nodeA = spineFor();
    const nodeB = spineFor();
    const url = "https://cdn.example.com/remoteEntry.server.bbb.js";
    const digest = computeSri(bodies.get(url)!);

    await Effect.runPromise(nodeA.pin(url, digest));
    await Effect.runPromise(nodeB.pin(url, digest));
    await Effect.runPromise(nodeA.unpin(url));

    expect(nodeA.digestOf(url)).toBeUndefined();
    expect(nodeB.digestOf(url)).toBe(digest);
  });

  it("a load refusal on one node leaves the other node's hook state clean", async () => {
    const nodeA = spineFor();
    const nodeB = spineFor();
    const url = "https://cdn.example.com/remoteEntry.server.ccc.js";
    const digest = computeSri("tampered content — mismatch against the pin");

    await Effect.runPromise(nodeA.pin(url, digest));
    await expect(Effect.runPromise(nodeA.warm(url, digest))).rejects.toThrow();

    expect(nodeB.hookHandler(url, {})).toBeUndefined();
    expect(nodeA.digestOf(url)).toBe(digest);
  });
});
