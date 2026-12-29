import { Data, Effect } from "effect";
import { describeCause } from "./errors";

/**
 * The last-known-good store behind the verified-fetch pipeline (ADR 0046).
 * The production implementation is everything-dev's bundle cache; tests
 * provide an in-memory fake. Implementations REPORT failures as
 * `BundleCacheError` — the spine owns the best-effort policy (a read failure
 * logs and degrades to a miss; a write failure logs and is skipped), because
 * cache
 * health is never load-bearing for correctness: serving requires the cached
 * bytes to satisfy the same pin the origin bytes would. A `null` read is a
 * MISS (the URL is not cached, or not cacheable) — never an error.
 */
export class BundleCacheError extends Data.TaggedError("BundleCacheError")<{
  readonly op: "read" | "write";
  readonly url: string;
  readonly cause: unknown;
}> {
  override get message() {
    return `the bundle cache ${this.op} for ${this.url} failed (${describeCause(this.cause)}) — last-known-good is unavailable for this load`;
  }
}

export interface BundleCacheService {
  readonly read: (url: string) => Effect.Effect<Uint8Array | null, BundleCacheError>;
  readonly write: (url: string, bytes: Uint8Array) => Effect.Effect<void, BundleCacheError>;
}

/** The standalone default: no cache — every pinned load verifies from the
 * origin. */
export const BundleCacheNone: BundleCacheService = {
  read: () => Effect.succeed(null),
  write: () => Effect.void,
};
