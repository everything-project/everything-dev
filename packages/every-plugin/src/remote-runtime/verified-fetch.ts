import { Effect } from "effect";
import { ProvenanceUnknown } from "../integrity";

/**
 * The network seam behind the verified-fetch pipeline. Production uses the
 * process fetch with a deadline (`VerifiedFetchLive`); tests script a fake —
 * the one place the outside world enters the pipeline, so everything above
 * it (the spine, the negotiation, the loader caches) runs for real in tests.
 */
export interface VerifiedFetchService {
  readonly fetch: (url: string, init?: RequestInit) => Effect.Effect<Response, ProvenanceUnknown>;
}

export const VerifiedFetchLive = (timeoutMs = 30_000): VerifiedFetchService => ({
  fetch: (url, init) =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) {
          throw new ProvenanceUnknown({ url, cause: `HTTP ${res.status} ${res.statusText}` });
        }
        return res;
      },
      catch: (cause): ProvenanceUnknown =>
        cause instanceof ProvenanceUnknown ? cause : new ProvenanceUnknown({ url, cause }),
    }),
});
