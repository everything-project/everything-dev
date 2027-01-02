import { sha256Digest } from "../../src/services/deploy/artifact-store/oci-client";

/** In-memory Distribution-spec stand-in: enough surface for the client's
 * blob/manifest lifecycle, including the Bearer challenge and HEAD semantics.
 * Shared by the artifact-store and verify-chain suites.
 */
interface StoredBlob {
  bytes: Uint8Array;
}

/** In-memory Distribution-spec stand-in: enough surface for the client's
 * blob/manifest lifecycle, including the Bearer challenge and HEAD semantics. */
export function mockRegistry() {
  const blobs = new Map<string, StoredBlob>();
  const manifests = new Map<string, Uint8Array>();
  let sessions = 0;
  const requests: Array<{ method: string; path: string }> = [];

  const digestOf = (bytes: Uint8Array) => sha256Digest(bytes);

  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    if (path === "/v2/" && !headers.get("Authorization")) {
      return new Response(null, {
        status: 401,
        headers: {
          "www-authenticate": `Bearer realm="https://auth.example.com/token",service="ghcr.io",scope="repository:x:pull,push"`,
        },
      });
    }
    if (url.host === "auth.example.com" && path === "/token") {
      return new Response(JSON.stringify({ token: "test-token" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (headers.get("Authorization") !== "Bearer test-token") {
      return new Response("unauthorized", { status: 401 });
    }
    if (path === "/v2/") {
      return new Response(null, { status: 200 });
    }
    const blobMatch = /^\/v2\/(.+)\/blobs\/(sha256:[a-f0-9]+)$/.exec(path);
    if (blobMatch) {
      const digest = blobMatch[2]!;
      if (method === "HEAD") {
        requests.push({ method, path });
        return new Response(null, { status: blobs.has(digest) ? 200 : 404 });
      }
      const blob = blobs.get(digest);
      if (!blob) return new Response("not found", { status: 404 });
      return new Response(blob.bytes as unknown as BodyInit, { status: 200 });
    }
    if (path.endsWith("/blobs/uploads/") && method === "POST") {
      const repo = path.slice("/v2/".length, -"/blobs/uploads/".length);
      sessions += 1;
      return new Response(null, {
        status: 202,
        headers: { location: `https://registry.example.com/v2/${repo}/blobs/uploads/${sessions}` },
      });
    }
    if (path.includes("/blobs/uploads/") && method === "PUT") {
      const digest = url.searchParams.get("digest")!;
      const bytes = new Uint8Array((init.body ?? new Uint8Array()) as unknown as ArrayBuffer);
      blobs.set(digest, { bytes });
      requests.push({ method, path });
      return new Response(null, { status: 201 });
    }
    const manifestMatch = /^\/v2\/(.+)\/manifests\/(.+)$/.exec(path);
    const manifestBytes =
      typeof init.body === "string"
        ? new TextEncoder().encode(init.body)
        : new Uint8Array((init.body ?? new Uint8Array()) as unknown as ArrayBuffer);
    if (manifestMatch && method === "PUT") {
      const bytes = manifestBytes;
      const digest = digestOf(bytes);
      manifests.set(`${manifestMatch[1]}:${manifestMatch[2]}`, bytes);
      return new Response(null, {
        status: 201,
        headers: { "docker-content-digest": digest },
      });
    }
    if (manifestMatch && method === "GET") {
      const found =
        manifests.get(`${manifestMatch[1]}:${manifestMatch[2]}`) ??
        [...manifests.entries()].find(([, m]) => digestOf(m) === manifestMatch[2])?.[1];
      if (!found) return new Response("not found", { status: 404 });
      return new Response(found as unknown as BodyInit, {
        status: 200,
        headers: {
          "content-type": "application/vnd.oci.image.manifest.v1+json",
          "docker-content-digest": digestOf(found),
        },
      });
    }
    return new Response("no route", { status: 500 });
  }) as typeof fetch;

  return {
    fetchImpl,
    blobs,
    requests,
    hasBlob: (bytes: Uint8Array) => blobs.has(digestOf(bytes)),
  };
}
