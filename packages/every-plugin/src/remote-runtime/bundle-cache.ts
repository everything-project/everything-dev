import { Effect } from "effect";

/**
 * The last-known-good store behind the verified-fetch pipeline (ADR 0046).
 * The production implementation is everything-dev's bundle cache; the seam
 * never reaches past this interface, and a standalone consumer passes
 * `BundleCacheNone`. Implementations must never fail: reads return null and
 * writes swallow their own errors — cache health is never load-bearing for
 * correctness, because serving requires the cached bytes to satisfy the
 * same pin as the origin bytes would.
 */
export interface BundleCache {
  readonly read: (url: string) => Effect.Effect<Uint8Array | null>;
  readonly write: (url: string, bytes: Uint8Array) => Effect.Effect<void>;
}

export const BundleCacheNone: BundleCache = {
  read: () => Effect.succeed(null),
  write: () => Effect.void,
};
