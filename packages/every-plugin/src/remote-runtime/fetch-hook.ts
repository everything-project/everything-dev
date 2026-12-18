import { isManifestDocumentUrl, manifestBaseOf } from "../ui/manifest/contract";

export interface ManifestFetchOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * Normalizes any manifest document (fixed or hash-named) so the node-side
 * snapshot composes absolute URLs: a relative publicPath left in place gets
 * the runtime's blind `https:` prefix in Node and the entry fetch dies on a
 * DNS lookup of the file name. Non-manifest URLs pass through untouched
 * (void) so the composed fetch hook's integrity stage handles them.
 */
export const normalizeManifestDocument = (
  url: unknown,
  init: RequestInit | undefined,
  options: ManifestFetchOptions = {},
): Promise<Response> | undefined => {
  if (typeof url !== "string" || !isManifestDocumentUrl(url)) return;
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  return doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    .then((res) => {
      if (!res.ok) {
        throw new Error(`manifest fetch failed for ${url} (HTTP ${res.status} ${res.statusText})`);
      }
      return res.json() as Promise<Record<string, unknown>>;
    })
    .then((json) => {
      const metaData = (json.metaData as Record<string, unknown> | undefined) ?? {};
      metaData.ssrPublicPath = metaData.ssrPublicPath ?? manifestBaseOf(url);
      if (metaData.publicPath === "auto" || metaData.publicPath === "") metaData.publicPath = "/";
      json.metaData = metaData;
      return new Response(JSON.stringify(json), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
};
