import { describe, expect, it } from "vitest";
import {
  BUNDLE_ARTIFACT_TYPE,
  bundleConfig,
  dualWriteBundle,
  isAvailabilityError,
  ociRepoName,
  pushBundleArtifact,
  readOciEnv,
} from "../../src/services/deploy/artifact-store/bundle";
import {
  OciClient,
  OciError,
  sha256Digest,
} from "../../src/services/deploy/artifact-store/oci-client";

interface StoredBlob {
  bytes: Uint8Array;
}

/** In-memory Distribution-spec stand-in: enough surface for the client's
 * blob/manifest lifecycle, including the Bearer challenge and HEAD semantics. */
function mockRegistry() {
  const blobs = new Map<string, StoredBlob>();
  const manifests = new Map<string, { bytes: Uint8Array; tag?: string }>();
  let sessions = 0;
  let challenged = false;
  const requests: Array<{ op: string; method: string; path: string }> = [];

  const digestOf = (bytes: Uint8Array) => sha256Digest(bytes);

  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    if (!challenged && path === "/v2/") {
      challenged = true;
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
    const blobMatch = /^\/v2\/(.+)\/blobs\/(sha256:[a-f0-9]+)$/.exec(path);
    if (blobMatch) {
      const digest = blobMatch[2]!;
      if (method === "HEAD") {
        requests.push({ op: "head", method, path });
        return new Response(null, { status: blobs.has(digest) ? 200 : 404 });
      }
      const blob = blobs.get(digest);
      if (!blob) return new Response("not found", { status: 404 });
      return new Response(blob.bytes as unknown as BodyInit, { status: 200 });
    }
    if (path === "/v2/") {
      return new Response(null, { status: 200 });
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
      requests.push({ op: "put", method, path });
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
      manifests.set(`${manifestMatch[1]}:${manifestMatch[2]}`, { bytes, tag: manifestMatch[2] });
      return new Response(null, {
        status: 201,
        headers: { "docker-content-digest": digest },
      });
    }
    if (manifestMatch && method === "GET") {
      const found =
        manifests.get(`${manifestMatch[1]}:${manifestMatch[2]}`) ??
        [...manifests.entries()].find(([, m]) => digestOf(m.bytes) === manifestMatch[2])?.[1];
      if (!found) return new Response("not found", { status: 404 });
      return new Response(found.bytes as unknown as BodyInit, {
        status: 200,
        headers: {
          "content-type": "application/vnd.oci.image.manifest.v1+json",
          "docker-content-digest": digestOf(found.bytes),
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

const TEST_PROFILE = { auth: "bearer" as const, gc: false, concurrency: 4 };

const files = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    path: `chunk.${i}.js`,
    bytes: new TextEncoder().encode(`console.log(${i})`),
  }));

describe("oci client", () => {
  it("performs the bearer handshake once and reuses the token", async () => {
    const reg = mockRegistry();
    const client = new OciClient({
      url: "https://registry.example.com",
      token: "test-token",
      user: "tester",
      profile: TEST_PROFILE,
      fetchImpl: reg.fetchImpl,
    });
    expect(await client.ping()).toBe(true);
    expect(await client.ping()).toBe(true);
    expect(reg.requests.filter((r) => r.method === "HEAD")).toHaveLength(0);
  });

  it("skips blob upload when the registry already has the digest", async () => {
    const reg = mockRegistry();
    const client = new OciClient({
      url: "https://registry.example.com",
      token: "test-token",
      user: "tester",
      profile: TEST_PROFILE,
      fetchImpl: reg.fetchImpl,
    });
    const bytes = new TextEncoder().encode("same bytes");
    await client.uploadBlob("test-repo", bytes);
    const stats = { blobsUploaded: 0, blobsPresent: 0, requests: 0 };
    await client.uploadBlob("test-repo", bytes, stats);
    expect(stats.blobsPresent).toBe(1);
    expect(stats.blobsUploaded).toBe(0);
  });
});

describe("pushBundleArtifact", () => {
  it("round-trips the config with the per-file SRI map and reports layer digests", async () => {
    const reg = mockRegistry();
    const client = new OciClient({
      url: "https://registry.example.com",
      token: "test-token",
      user: "tester",
      profile: TEST_PROFILE,
      fetchImpl: reg.fetchImpl,
    });
    const result = await pushBundleArtifact({
      client,
      repo: "test-repo",
      tag: "abc123",
      files: files(3),
    });
    expect(result.manifestDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(Object.keys(result.config.files)).toHaveLength(3);
    for (const file of files(3)) {
      expect(result.config.files[file.path]!.sri).toMatch(/^sha384-/);
      expect(reg.hasBlob(file.bytes)).toBe(true);
    }
    expect(result.stats.blobsUploaded).toBe(4);
  });
});

describe("dualWriteBundle", () => {
  const env = { url: "https://registry.example.com", user: "tester", token: "test-token" };

  it("passes when the pushed SRI map equals the legacy integrity map", async () => {
    const reg = mockRegistry();
    const dist = files(3);
    const integrity = Object.fromEntries(
      Object.entries(bundleConfig(dist).files).map(([path, d]) => [path, d.sri]),
    );
    const outcome = await dualWriteBundle({
      oci: env,
      profile: TEST_PROFILE,
      account: "acct",
      gateway: "gw",
      workspace: "ws",
      tag: "dir0001",
      files: dist,
      integrity,
      fetchImpl: reg.fetchImpl,
    });
    expect(outcome.digestsMatched).toBe(true);
    expect(outcome.sriMatched).toBe(true);
    expect(outcome.repo).toBe("acct/gw/ws");
  });

  it("fails loud when the legacy SRI map disagrees with the pushed bytes", async () => {
    const reg = mockRegistry();
    await expect(
      dualWriteBundle({
        oci: env,
        profile: TEST_PROFILE,
        account: "acct",
        gateway: "gw",
        workspace: "ws",
        tag: "dir0002",
        files: files(2),
        integrity: { "chunk.0.js": "sha384-bad" },
        fetchImpl: reg.fetchImpl,
      }),
    ).rejects.toThrow(/digest mismatch/);
  });
});

describe("helpers", () => {
  it("lowercases the repo name", () => {
    expect(ociRepoName({ account: "Acct", gateway: "gw", workspace: "My-App" })).toBe(
      "acct/gw/my-app",
    );
  });

  it("reads OCI config from env", () => {
    expect(readOciEnv({})).toBeUndefined();
    expect(readOciEnv({ BOS_OCI_REGISTRY: "https://ghcr.io", BOS_OCI_TOKEN: "t" })).toEqual({
      url: "https://ghcr.io",
      token: "t",
    });
  });

  it("uses the plan's media types", () => {
    expect(BUNDLE_ARTIFACT_TYPE).toBe("application/vnd.everything.bundle.v1");
  });
});

describe("credentials and failure policy", () => {
  it("mints the bearer token through the provider at first use", async () => {
    const reg = mockRegistry();
    let mints = 0;
    const client = new OciClient({
      url: "https://registry.example.com",
      tokenProvider: async () => {
        mints += 1;
        return "test-token";
      },
      user: "tester",
      profile: TEST_PROFILE,
      fetchImpl: reg.fetchImpl,
    });
    await client.ping();
    await client.ping();
    expect(mints).toBe(1);
  });

  it("classifies registry outages as availability failures and everything else as fatal", () => {
    expect(isAvailabilityError(new TypeError("fetch failed"))).toBe(true);
    expect(isAvailabilityError(new OciError("boom", "op", 503))).toBe(true);
    expect(isAvailabilityError(new OciError("boom", "op", 429))).toBe(true);
    expect(isAvailabilityError(new OciError("boom", "op"))).toBe(false);
    expect(isAvailabilityError(new Error("digest mismatch for acct/gw/ws"))).toBe(false);
    expect(isAvailabilityError(new OciError("boom", "op", 401))).toBe(false);
    expect(isAvailabilityError(new OciError("boom", "op", 404))).toBe(false);
  });

  it("unknown hosts have no implicit profile", () => {
    const reg = mockRegistry();
    expect(
      () =>
        new OciClient({
          url: "https://registry.example.com",
          token: "test-token",
          fetchImpl: reg.fetchImpl,
        }),
    ).toThrow(/no registry profile/);
  });
});

describe("security boundaries", () => {
  it("rejects cleartext registry URLs outside local development", () => {
    expect(
      () =>
        new OciClient({
          url: "http://registry.example.com",
          token: "t",
          profile: TEST_PROFILE,
        }),
    ).toThrow(/must be https/);
    expect(
      () =>
        new OciClient({
          url: "http://localhost:5000",
          token: "t",
          profile: TEST_PROFILE,
        }),
    ).not.toThrow();
  });

  it("rejects repository coordinates that escape the namespace", () => {
    expect(() => ociRepoName({ account: "a", gateway: "g", workspace: "../other" })).toThrow(
      /invalid OCI repository coordinates/,
    );
    expect(() => ociRepoName({ account: "a/b", gateway: "g", workspace: "w" })).toThrow(
      /invalid OCI repository coordinates/,
    );
    expect(ociRepoName({ account: "a", gateway: "g", workspace: "app.ui" })).toBe("a/g/app.ui");
  });

  it("verifies pulled blob bytes against the requested digest", async () => {
    const reg = mockRegistry();
    const client = new OciClient({
      url: "https://registry.example.com",
      token: "test-token",
      user: "tester",
      profile: TEST_PROFILE,
      fetchImpl: reg.fetchImpl,
    });
    const bytes = new TextEncoder().encode("tamper-check");
    const digest = await client.uploadBlob("test-repo", bytes);
    reg.blobs.set(digest, { bytes: new TextEncoder().encode("tampered!") });
    await expect(client.getBlob("test-repo", digest)).rejects.toThrow(/do not match/);
  });
});
