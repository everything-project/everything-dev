import { Cache, Context, Duration, Effect, Exit } from "effect";
import {
  computeSri,
  type FetchAndCheckError,
  IntegrityMismatch,
  ProvenanceUnknown,
} from "../integrity";
import { isManifestDocumentUrl } from "../ui/manifest/contract";
import { BundleCacheNone, type BundleCacheService } from "./bundle-cache";
import { VerifiedBytesError } from "./errors";
import { normalizeManifestDocument } from "./fetch-hook";
import { memoryPinLedger, type PinLedgerService } from "./pin-ledger";
import type { VerifiedFetchService } from "./verified-fetch";
import { liveVerifiedFetch } from "./verified-fetch";

const VERIFIED_CAPACITY = 128;
const VERIFIED_TTL = Duration.minutes(5);

export interface IntegritySpineDeps {
  readonly verifiedFetch: VerifiedFetchService;
  readonly cache: BundleCacheService;
  readonly ledger: PinLedgerService;
}

/**
 * The one verified-fetch pipeline (ADR 0046): the verified-bytes cache and
 * the single handler every node-plane MF instance installs on its declared
 * `loaderHook.fetch` at creation. Contracts:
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
 * - `digestOf` is a synchronous read; `pin`/`unpin` last-writer-wins at the
 *   URL level (dev rebuilds re-pin the same dev entry URL). Remote-level
 *   contradiction refusals live above this interface, in the plane layers
 *   that hold the loaded-state context.
 */
export const makeIntegritySpine = (deps: IntegritySpineDeps): IntegritySpine["Service"] => {
  const doFetch = (url: string, init?: RequestInit): Promise<Response> =>
    Effect.runPromise(deps.verifiedFetch.fetch(url, init));

  const fetchAndVerify = (
    url: string,
    digest: string,
    init?: RequestInit,
  ): Effect.Effect<Uint8Array, FetchAndCheckError> =>
    Effect.gen(function* () {
      const res = yield* deps.verifiedFetch.fetch(url, init);
      const bytes = new Uint8Array(yield* Effect.promise(() => res.arrayBuffer()));
      // KEEP (#1938): a 0-byte 200 must never verify — even against a
      // digest-of-empty pinned by a raced read — because `serve` would hand
      // the hook's caller an empty script and the loader would evaluate it.
      // Treat empty as a mismatch so the bundle-cache fallback below still
      // has a chance to serve last-known-good.
      const isEmpty = bytes.length === 0;
      const computed = isEmpty ? null : computeSri(bytes);
      if (!isEmpty && computed === digest) {
        yield* deps.cache
          .write(url, bytes)
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning(`[SRI] bundle-cache write failed for ${url}: ${cause.message}`),
            ),
          );
        return bytes;
      }
      const cached = yield* deps.cache
        .read(url)
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(`[SRI] ${cause.message}`).pipe(Effect.as(null)),
          ),
        );
      if (cached && computeSri(cached) === digest) {
        yield* Effect.logWarning(
          `[SRI] origin bytes failed verification for ${url} — serving last-known-good from the bundle cache`,
        );
        return cached;
      }
      return yield* new IntegrityMismatch({
        url,
        expected: digest,
        actual: isEmpty ? `${computeSri(bytes)} (0-byte response)` : (computed ?? ""),
      });
    });

  const requestInitOf = new Map<string, RequestInit | undefined>();
  const verified = Effect.runSync(
    Cache.makeWith<string, Uint8Array, FetchAndCheckError>(
      (key) => {
        const url = entryOf(key);
        const init = requestInitOf.get(url);
        requestInitOf.delete(url);
        return fetchAndVerify(url, digestOf(key), init);
      },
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

  const verifiedBytesErrorOf = (url: string, cause: FetchAndCheckError): VerifiedBytesError =>
    cause instanceof IntegrityMismatch
      ? new VerifiedBytesError({
          tag: "integrity-mismatch",
          url,
          detail: `expected ${cause.expected}, served ${cause.actual}`,
          cause,
        })
      : new VerifiedBytesError({
          tag: "origin-unreachable",
          url,
          detail: cause instanceof ProvenanceUnknown ? cause.message : String(cause),
          cause,
        });

  const hookHandler = (
    url: string,
    init: RequestInit | undefined,
  ): Promise<Response> | undefined => {
    if (typeof url === "string" && isManifestDocumentUrl(url)) {
      return normalizeManifestDocument(url, init, doFetch);
    }
    const digest = deps.ledger.digestOf(url);
    if (!digest) return undefined;
    requestInitOf.set(url, init);
    return Effect.runPromise(
      Effect.map(Cache.get(verified, cacheKey.of(url, digest)), (bytes) => serve(url, bytes)).pipe(
        Effect.mapError((cause) => verifiedBytesErrorOf(url, cause)),
      ),
    );
  };

  return IntegritySpine.of({
    pin: (url, digest) => deps.ledger.pin(url, digest),
    unpin: (url) => deps.ledger.unpin(url),
    digestOf: (url) => deps.ledger.digestOf(url),
    warm: (url, digest) => Effect.asVoid(Cache.get(verified, cacheKey.of(url, digest))),
    evict: (url) => {
      cacheKey.bump(url);
    },
    hookHandler,
  });
};

/**
 * The standalone-default spine — `makeIntegritySpine` over the process's real
 * fetch, no disk cache, and a fresh memory ledger. The default expression
 * every plane that does not thread its own deps composes (write-once: the
 * pieces are the seam's exports; only this composition would otherwise be
 * duplicated). Overrides replace individual deps wholesale.
 */
export const makeStandaloneSpine = (
  overrides?: Partial<IntegritySpineDeps>,
): IntegritySpine["Service"] =>
  makeIntegritySpine({
    verifiedFetch: liveVerifiedFetch(),
    cache: BundleCacheNone,
    ledger: memoryPinLedger(),
    ...overrides,
  });

export class IntegritySpine extends Context.Service<
  IntegritySpine,
  {
    readonly pin: (url: string, digest: string) => Effect.Effect<void>;
    readonly unpin: (url: string) => Effect.Effect<void>;
    readonly digestOf: (url: string) => string | undefined;
    /** Fetch once, verify, cache the verified bytes. In-flight lookups for
     * the same URL+digest share one fetch; success TTLs 5 minutes. */
    readonly warm: (url: string, digest: string) => Effect.Effect<void, FetchAndCheckError>;
    /** Drop the verified bytes for one URL — an ownership change (unregister,
     * reload) re-probes the origin instead of serving the previous generation's
     * verified copy. */
    readonly evict: (url: string) => void;
    readonly hookHandler: (url: string, init?: RequestInit) => Promise<Response> | undefined;
  }
>()("every-remote/integrity/IntegritySpine") {}

const cacheKey = (() => {
  const epochs = new Map<string, number>();
  return {
    of: (url: string, digest: string): string => `${epochs.get(url) ?? 0}::${url}::${digest}`,
    bump: (url: string): void => {
      epochs.set(url, (epochs.get(url) ?? 0) + 1);
    },
  };
})();
const entryOf = (key: string): string => key.slice(key.indexOf("::") + 2, key.lastIndexOf("::"));
const digestOf = (key: string): string => key.slice(key.lastIndexOf("::") + 2);

const contentTypeOf = (url: string): string => {
  if (url.endsWith(".json")) return "application/json";
  if (url.endsWith(".mjs") || url.endsWith(".js")) return "text/javascript";
  return "application/octet-stream";
};
