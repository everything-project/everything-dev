import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { computeSri, ProvenanceUnknown } from "../../src/integrity";
import {
  BundleCacheError,
  BundleCacheNone,
  type BundleCacheService,
  type IntegritySpine,
  liveVerifiedFetch,
  makeIntegritySpine,
  memoryPinLedger,
  type PinLedgerService,
  type VerifiedFetchService,
} from "../../src/remote-runtime";

const ENTRY_BODY = "globalThis.__spine_probe = 'original';";

const fakeVerifiedFetch = (
  respond: (url: string) => Promise<Response>,
): { service: VerifiedFetchService; calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    service: {
      fetch: (url: string) => {
        calls.push(url);
        return Effect.tryPromise({
          try: () => respond(url),
          catch: (cause) => new ProvenanceUnknown({ url, cause }),
        });
      },
    },
  };
};

const memoryCache = (): { written: Map<string, Uint8Array>; service: BundleCacheService } => {
  const written = new Map<string, Uint8Array>();
  return {
    written,
    service: {
      read: (url) => Effect.succeed(written.get(url) ?? null),
      write: (url, bytes) =>
        Effect.sync(() => {
          written.set(url, bytes);
        }),
    },
  };
};

const failingCache = (): BundleCacheService => ({
  read: (url) =>
    Effect.fail(
      new BundleCacheError({ op: "read", url, cause: new Error("EACCES: permission denied") }),
    ),
  write: () => Effect.void,
});

const build = (deps: {
  verifiedFetch: VerifiedFetchService;
  cache: BundleCacheService;
  ledger?: PinLedgerService;
}): IntegritySpine["Service"] =>
  makeIntegritySpine({
    verifiedFetch: deps.verifiedFetch,
    cache: deps.cache,
    ledger: deps.ledger ?? memoryPinLedger(),
  });

describe("IntegritySpine — the one verified-fetch pipeline", () => {
  it("passes unpinned URLs through untouched (MF fetches as before)", async () => {
    const fake = fakeVerifiedFetch(async () => new Response("x"));
    const spine = build({
      verifiedFetch: fake.service,
      cache: BundleCacheNone,
    });
    const out = await spine.hookHandler("https://cdn.example/unpinned.js");
    expect(out).toBeUndefined();
    expect(fake.calls).toHaveLength(0);
  });

  it("serves the verified bytes as a Response and writes the bundle cache", async () => {
    const cache = memoryCache();
    const fake = fakeVerifiedFetch(async () => new Response(ENTRY_BODY));
    const spine = build({ verifiedFetch: fake.service, cache: cache.service });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    const res = await spine.hookHandler("https://cdn.example/entry.js");
    expect(res).toBeInstanceOf(Response);
    expect(await res?.text()).toBe(ENTRY_BODY);
    expect(cache.written.get("https://cdn.example/entry.js")).toBeDefined();
    expect(fake.calls).toEqual(["https://cdn.example/entry.js"]);
  });

  it("warm fills the cache and the hook serves it — the network sees one fetch", async () => {
    const cache = memoryCache();
    const fake = fakeVerifiedFetch(async () => new Response(ENTRY_BODY));
    const spine = build({ verifiedFetch: fake.service, cache: cache.service });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    await Effect.runPromise(spine.warm("https://cdn.example/entry.js", digest));
    const res = await spine.hookHandler("https://cdn.example/entry.js");
    expect(await res?.text()).toBe(ENTRY_BODY);
    expect(fake.calls).toEqual(["https://cdn.example/entry.js"]);
  });

  it("serves last-known-good cache bytes when the origin bytes fail the pin", async () => {
    const cache = memoryCache();
    cache.written.set("https://cdn.example/entry.js", new TextEncoder().encode(ENTRY_BODY));
    const fake = fakeVerifiedFetch(
      async () => new Response("globalThis.__spine_probe = 'tampered';"),
    );
    const spine = build({ verifiedFetch: fake.service, cache: cache.service });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    const res = await spine.hookHandler("https://cdn.example/entry.js");
    expect(await res?.text()).toBe(ENTRY_BODY);
  });

  it("rejects with VerifiedBytesError(integrity-mismatch) — an error never becomes a Response body", async () => {
    const fake = fakeVerifiedFetch(
      async () => new Response("globalThis.__spine_probe = 'tampered';"),
    );
    const spine = build({ verifiedFetch: fake.service, cache: BundleCacheNone });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    await expect(spine.hookHandler("https://cdn.example/entry.js")).rejects.toMatchObject({
      _tag: "VerifiedBytesError",
      tag: "integrity-mismatch",
      url: "https://cdn.example/entry.js",
    });
  });

  it("a 0-byte 200 fails loud even against a digest-of-empty pin (#1938) — never served", async () => {
    const empty = "";
    const fake = fakeVerifiedFetch(async () => new Response(empty));
    const spine = build({ verifiedFetch: fake.service, cache: BundleCacheNone });
    // The raced-read worst case: the ledger itself holds the empty body's
    // digest, so the SRI compare alone would pass and serve an empty script.
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", computeSri(empty)));
    await expect(spine.hookHandler("https://cdn.example/entry.js")).rejects.toMatchObject({
      _tag: "VerifiedBytesError",
      tag: "integrity-mismatch",
      url: "https://cdn.example/entry.js",
    });
  });

  it("an empty 200 falls back to last-known-good bundle-cache bytes instead of throwing through", async () => {
    const cache = memoryCache();
    cache.written.set("https://cdn.example/entry.js", new TextEncoder().encode(ENTRY_BODY));
    const fake = fakeVerifiedFetch(async () => new Response(""));
    const spine = build({ verifiedFetch: fake.service, cache: cache.service });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    const res = await spine.hookHandler("https://cdn.example/entry.js");
    expect(await res?.text()).toBe(ENTRY_BODY);
  });

  it("normalizes manifest documents before the ledger consult", async () => {
    const manifest = JSON.stringify({
      metaData: { publicPath: "auto" },
      exposes: [],
    });
    const fake = fakeVerifiedFetch(
      async () =>
        new Response(manifest, { status: 200, headers: { "content-type": "application/json" } }),
    );
    const spine = build({ verifiedFetch: fake.service, cache: BundleCacheNone });
    const res = await spine.hookHandler("https://cdn.example/bundles/mf-manifest.json");
    expect(res).toBeInstanceOf(Response);
    const json = (await res?.json()) as { metaData: { ssrPublicPath: string; publicPath: string } };
    expect(json.metaData.ssrPublicPath).toBe("https://cdn.example/bundles/");
    expect(json.metaData.publicPath).toBe("/");
  });

  it("an origin failure is VerifiedBytesError(origin-unreachable) on the hook, ProvenanceUnknown on warm — loud, uncached, re-probed", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const spine = build({
      verifiedFetch: liveVerifiedFetch(),
      cache: BundleCacheNone,
    });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    await expect(spine.hookHandler("https://cdn.example/entry.js")).rejects.toMatchObject({
      _tag: "VerifiedBytesError",
      tag: "origin-unreachable",
    });
    await expect(
      Effect.runPromise(spine.warm("https://cdn.example/entry.js", digest)),
    ).rejects.toMatchObject({ _tag: "ProvenanceUnknown" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("unpin drops the URL from the ledger — the hook passes through", async () => {
    const fake = fakeVerifiedFetch(async () => new Response(ENTRY_BODY));
    const spine = build({ verifiedFetch: fake.service, cache: BundleCacheNone });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    await Effect.runPromise(spine.unpin("https://cdn.example/entry.js"));
    expect(await spine.hookHandler("https://cdn.example/entry.js")).toBeUndefined();
  });
  it("a cache-read failure is logged as the cause and never masquerades as the diagnosis", async () => {
    const cache = failingCache();
    const fake = fakeVerifiedFetch(async () => new Response("tampered"));
    const spine = build({ verifiedFetch: fake.service, cache });
    const digest = computeSri(ENTRY_BODY);
    await Effect.runPromise(spine.pin("https://cdn.example/entry.js", digest));
    const error = await Effect.runPromise(
      spine.warm("https://cdn.example/entry.js", digest).pipe(Effect.flip),
    );
    expect(String(error)).toContain("integrity mismatch");
    expect(String(error)).toContain("expected sha384-");
  });
});
