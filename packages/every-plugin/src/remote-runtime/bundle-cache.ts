import { Effect } from "effect";

/**
 * The last-known-good store behind the verified-fetch pipeline (ADR 0046).
 * The production implementation is everything-dev's bundle cache; tests
 * provide an in-memory fake. Implementations must never fail: reads return
 * null and writes swallow their own errors — cache health is never
 * load-bearing for correctness, because serving requires the cached bytes to
 * satisfy the same pin the origin bytes would.
 */
export interface BundleCacheService {
  readonly read: (url: string) => Effect.Effect<Uint8Array | null>;
  readonly write: (url: string, bytes: Uint8Array) => Effect.Effect<void>;
}

/** The standalone default: no cache — every pinned load verifies from the
 * origin. */
export const BundleCacheNone: BundleCacheService = {
  read: () => Effect.succeed(null),
  write: () => Effect.void,
};
