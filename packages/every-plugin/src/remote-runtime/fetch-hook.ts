import { isManifestDocumentUrl, manifestBaseOf } from "../ui/manifest/contract";

/**
 * Normalizes any manifest document (fixed or hash-named) so the node-side
 * snapshot composes absolute URLs: a relative publicPath left in place gets
 * the runtime's blind `https:` prefix in Node and the entry fetch dies on a
 * DNS lookup of the file name. Non-manifest URLs pass through untouched
 * (undefined) so the composed fetch hook's integrity stage handles them. The
 * fetch rides the caller's adapter (the VerifiedFetch seam), never the raw
 * global.
 */
export const normalizeManifestDocument = (
  url: unknown,
  init: RequestInit | undefined,
  doFetch: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<Response> | undefined => {
  if (typeof url !== "string" || !isManifestDocumentUrl(url)) return;
  return doFetch(url, init)
    .then((res) => res.json() as Promise<Record<string, unknown>>)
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
