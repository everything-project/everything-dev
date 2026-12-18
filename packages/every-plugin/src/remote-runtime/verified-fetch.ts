import { Effect } from "effect";
import { ProvenanceUnknown } from "../integrity";

/**
 * The network seam behind the verified-fetch pipeline. Production uses the
 * process fetch with a deadline and the bounded-download cap (ADR 0036's
 * decompression-stage mitigation: the cap applies to the streamed bytes, so
 * a lying content-length cannot bypass it); tests script a fake — the one
 * place the outside world enters the pipeline, so everything above it (the
 * spine, the negotiation, the loader caches) runs for real in tests.
 */
export interface VerifiedFetchService {
  readonly fetch: (url: string, init?: RequestInit) => Effect.Effect<Response, ProvenanceUnknown>;
}

const DEFAULT_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

const boundedBodyOf = async (res: Response, url: string, maxBytes: number): Promise<Response> => {
  const contentLength = Number(res.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new ProvenanceUnknown({
      url,
      cause: `response exceeds the ${maxBytes}-byte fetch cap (content-length ${contentLength})`,
    });
  }
  const reader = res.body?.getReader();
  if (!reader) return res;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ProvenanceUnknown({
        url,
        cause: `response body exceeds the ${maxBytes}-byte fetch cap (${total} bytes streamed)`,
      });
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(body, { status: res.status, headers: res.headers });
};

export const liveVerifiedFetch = (
  timeoutMs = 30_000,
  maxBytes = DEFAULT_MAX_RESPONSE_BYTES,
): VerifiedFetchService => ({
  fetch: (url, init) =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) {
          throw new ProvenanceUnknown({ url, cause: `HTTP ${res.status} ${res.statusText}` });
        }
        return boundedBodyOf(res, url, maxBytes);
      },
      catch: (cause): ProvenanceUnknown =>
        cause instanceof ProvenanceUnknown ? cause : new ProvenanceUnknown({ url, cause }),
    }),
});
