import { Cache, Context, Duration, Effect, Exit, Layer } from "effect";
import {
  computeSri,
  type FetchAndCheckError,
  IntegrityMismatch,
  ProvenanceUnknown,
} from "../integrity";
import type { BundleCache } from "./bundle-cache";
import { normalizeManifestDocument } from "./fetch-hook";
import type { FetchHookHandler } from "./remote-runtime";

const VERIFIED_CAPACITY = 512;
const VERIFIED_TTL = Duration.minutes(5);
const BYTE_FETCH_TIMEOUT_MS = 30_000;
const MANIFEST_TIMEOUT_MS = 15_000;

export interface IntegritySpineDeps {
  readonly cache: BundleCache;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * The one verified-fetch pipeline (ADR 0046): the URL→digest ledger, the
 * verified-bytes cache, and the single handler every node-plane MF instance
 * installs on its declared `loaderHook.fetch` at creation. Contracts:
 *
 * - `hookHandler` returns a `Response` of verified bytes for pinned URLs —
 *   MF's own `vm.Script` loader evaluates exactly those bytes, so the bytes
 *   that pass the check are provably the bytes that run (#1553).
 * - Manifest-document URLs are normalized (pinned or not) before the ledger
 *   consult.
 * - `warm` eagerly fetches, verifies, and caches one pinned URL — the
 *   fail-fast-before-`loadRemote` timing; the hook then serves the cache, so
 *   the network sees exactly one fetch.
 * - A verification failure is never cached (the next warm re-probes) and
 *   THROWS — an error must never become a Response body, because MF would
 *   evaluate it as script and surface a syntax error instead of the cause.
 * - Serving cache bytes requires them to satisfy the same pin, so cache
 *   corruption can never serve wrong bytes (ADR 0036 fail-loud posture).
 */
export class IntegritySpine extends Context.Service<
  IntegritySpine,
  {
    /** Register (or supersede) the digest one URL must verify under.
     * URL-level, last-writer-wins by design: dev rebuilds re-pin the same
     * dev entry URL. Remote-level contradiction refusals (a loaded container
     * verified under a different pin) live above this interface, in the
     * plane layers that hold the loaded-state context. */
    readonly pin: (url: string, digest: string) => Effect.Effect<void>;
    readonly digestOf: (url: string) => Effect.Effect<string | undefined>;
    /** Fetch once, verify, cache the verified bytes. In-flight lookups for
     * the same URL+digest share one fetch; success TTLs 5 minutes. */
    readonly warm: (url: string, digest: string) => Effect.Effect<void, FetchAndCheckError>;
    readonly hookHandler: FetchHookHandler;
  }
>()("every-remote/integrity/IntegritySpine") {
  static readonly layer = (deps: IntegritySpineDeps) =>
    Layer.succeed(IntegritySpine, makeIntegritySpine(deps));
}

export const makeIntegritySpine = (deps: IntegritySpineDeps): IntegritySpine["Service"] => {
  const ledger = new Map<string, string>();
  const doFetch = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? BYTE_FETCH_TIMEOUT_MS;

  const fetchAndVerify = (
    url: string,
    digest: string,
  ): Effect.Effect<Uint8Array, FetchAndCheckError> =>
    Effect.gen(function* () {
      const bytes = yield* Effect.tryPromise({
        try: async () => {
          const res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) });
          if (!res.ok) {
            throw new ProvenanceUnknown({ url, cause: `HTTP ${res.status} ${res.statusText}` });
          }
          return new Uint8Array(await res.arrayBuffer());
        },
        catch: (cause): FetchAndCheckError =>
          cause instanceof ProvenanceUnknown || cause instanceof IntegrityMismatch
            ? cause
            : new ProvenanceUnknown({ url, cause }),
      });
      const computed = computeSri(bytes);
      if (computed === digest) {
        yield* deps.cache.write(url, bytes);
        return bytes;
      }
      const cached = yield* deps.cache.read(url);
      if (cached && computeSri(cached) === digest) {
        yield* Effect.logWarning(
          `[SRI] origin bytes failed verification for ${url} — serving last-known-good from the bundle cache`,
        );
        return cached;
      }
      return yield* new IntegrityMismatch({ url, expected: digest, actual: computed });
    });

  const verified = Effect.runSync(
    Cache.makeWith<string, Uint8Array, FetchAndCheckError>(
      (key) => fetchAndVerify(entryOf(key), digestOf(key)),
      {
        capacity: VERIFIED_CAPACITY,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? VERIFIED_TTL : Duration.zero),
      },
    ),
  );

  const serve = (url: string, bytes: Uint8Array): Response =>
    new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-type": contentTypeOf(url) },
    });

  const hookHandler: FetchHookHandler = (url, init) => {
    const normalized = normalizeManifestDocument(url, init, {
      fetchImpl: deps.fetchImpl,
      timeoutMs: MANIFEST_TIMEOUT_MS,
    });
    if (normalized) return normalized;
    if (typeof url !== "string") return;
    const digest = ledger.get(url);
    if (!digest) return;
    return Effect.runPromise(
      Effect.map(Cache.get(verified, cacheKey(url, digest)), (bytes) => serve(url, bytes)),
    );
  };

  return IntegritySpine.of({
    pin: (url, digest) =>
      Effect.sync(() => {
        ledger.set(url, digest);
      }),
    digestOf: (url) => Effect.sync(() => ledger.get(url)),
    warm: (url, digest) => Effect.asVoid(Cache.get(verified, cacheKey(url, digest))),
    hookHandler,
  });
};

const cacheKey = (url: string, digest: string): string => `${url}::${digest}`;
const entryOf = (key: string): string => key.slice(0, key.lastIndexOf("::"));
const digestOf = (key: string): string => key.slice(key.lastIndexOf("::") + 2);

const contentTypeOf = (url: string): string => {
  if (url.endsWith(".json")) return "application/json";
  if (url.endsWith(".mjs") || url.endsWith(".js")) return "text/javascript";
  return "application/octet-stream";
};
