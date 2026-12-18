import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { computeSri } from "../../src/integrity";
import type { BundleCache } from "../../src/remote-runtime/bundle-cache";
import { makeIntegritySpine } from "../../src/remote-runtime/integrity-spine";

const ENTRY_BODY = "globalThis.__spine_probe = 'original';";

const memoryCache = (): BundleCache & { written: Map<string, Uint8Array> } => {
  const written = new Map<string, Uint8Array>();
  return {
    written,
    read: (url) => Effect.succeed(written.get(url) ?? null),
    write: (url, bytes) =>
      Effect.sync(() => {
        written.set(url, bytes);
      }),
  };
};

const fetchServing = (body: string, status = 200) =>
  vi.fn(async () => new Response(body, { status, headers: { "content-type": "text/javascript" } }));

describe("IntegritySpine — the one verified-fetch pipeline", () => {
  it("passes unpinned URLs through untouched (MF fetches as before)", async () => {
    const spine = makeIntegritySpine({ cache: memoryCache(), fetchImpl: fetchServing("x") });
    const out = spine.hookHandler("https://cdn.example/unpinned.js");
    expect(out).toBeUndefined();
  });

  it("serves the verified bytes as a Response and writes the bundle cache", async () => {
    const cache = memoryCache();
    const fetchImpl = fetchServing(ENTRY_BODY);
    const spine = makeIntegritySpine({ cache, fetchImpl });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    const res = await spine.hookHandler("https://cdn.example/entry.js");
    expect(res).toBeInstanceOf(Response);
    expect(await res?.text()).toBe(ENTRY_BODY);
    expect(cache.written.get("https://cdn.example/entry.js")).toBeDefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("warm fills the cache and the hook serves it — the network sees one fetch", async () => {
    const fetchImpl = fetchServing(ENTRY_BODY);
    const spine = makeIntegritySpine({ cache: memoryCache(), fetchImpl });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    await Effect.runPromise(spine.warm("https://cdn.example/entry.js", digest));
    const res = await spine.hookHandler("https://cdn.example/entry.js");
    expect(await res?.text()).toBe(ENTRY_BODY);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("serves last-known-good cache bytes when the origin bytes fail the pin", async () => {
    const cache = memoryCache();
    cache.written.set("https://cdn.example/entry.js", new TextEncoder().encode(ENTRY_BODY));
    const spine = makeIntegritySpine({
      cache,
      fetchImpl: fetchServing("globalThis.__spine_probe = 'tampered';"),
    });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    const res = await spine.hookHandler("https://cdn.example/entry.js");
    expect(await res?.text()).toBe(ENTRY_BODY);
  });

  it("rejects with IntegrityMismatch — an error never becomes a Response body", async () => {
    const spine = makeIntegritySpine({
      cache: memoryCache(),
      fetchImpl: fetchServing("globalThis.__spine_probe = 'tampered';"),
    });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    await expect(spine.hookHandler("https://cdn.example/entry.js")).rejects.toMatchObject({
      _tag: "IntegrityMismatch",
      expected: digest,
    });
  });

  it("normalizes manifest documents before the ledger consult", async () => {
    const manifest = JSON.stringify({
      metaData: { publicPath: "auto" },
      exposes: [],
    });
    const spine = makeIntegritySpine({
      cache: memoryCache(),
      fetchImpl: fetchServing(manifest, 200),
    });
    const res = await spine.hookHandler("https://cdn.example/bundles/mf-manifest.json");
    expect(res).toBeInstanceOf(Response);
    const json = (await res?.json()) as { metaData: { ssrPublicPath: string; publicPath: string } };
    expect(json.metaData.ssrPublicPath).toBe("https://cdn.example/bundles/");
    expect(json.metaData.publicPath).toBe("/");
  });

  it("an origin failure is ProvenanceUnknown — loud, uncached, re-probed", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 500 }));
    const spine = makeIntegritySpine({ cache: memoryCache(), fetchImpl });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    await expect(spine.hookHandler("https://cdn.example/entry.js")).rejects.toMatchObject({
      _tag: "ProvenanceUnknown",
    });
    await expect(
      Effect.runPromise(spine.warm("https://cdn.example/entry.js", digest)),
    ).rejects.toMatchObject({
      _tag: "ProvenanceUnknown",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
