import { describe, expect, it } from "vitest";
import { bundleConfig } from "../../src/services/deploy/artifact-store/bundle";
import {
  isAvailabilityError,
  OciClient,
  OciError,
  ociRepoName,
  readOciEnv,
  sha256Digest,
} from "../../src/services/deploy/artifact-store/oci-client";
import {
  LegacyUploadStore,
  OciArtifactStore,
  putAndVerifyAgainstLegacy,
  resolveArtifactStore,
} from "../../src/services/deploy/artifact-store/store";

interface StoredBlob {
  bytes: Uint8Array;
}

/** In-memory Distribution-spec stand-in: enough surface for the client's
 * blob/manifest lifecycle, including the Bearer challenge and HEAD semantics. */
function mockRegistry() {
  const blobs = new Map<string, StoredBlob>();
  const manifests = new Map<string, Uint8Array>();
  let sessions = 0;
  let challenged = false;
  const requests: Array<{ method: string; path: string }> = [];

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

const TEST_PROFILE = { auth: "bearer" as const, gc: false, concurrency: 4 };

const files = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    path: `chunk.${i}.js`,
    bytes: new TextEncoder().encode(`console.log(${i})`),
  }));

const store = (reg: { fetchImpl: typeof fetch }, repo = "test/gw/ws") =>
  new OciArtifactStore({
    oci: { url: "https://registry.example.com", user: "tester", token: "test-token" },
    account: repo.split("/")[0]!,
    gateway: repo.split("/")[1]!,
    workspace: repo.split("/")[2]!,
    profile: TEST_PROFILE,
    fetchImpl: reg.fetchImpl,
  });

describe("OciArtifactStore", () => {
  it("put → get by digest round-trips the per-file SRI map", async () => {
    const reg = mockRegistry();
    const dist = files(3);
    const s = store(reg);
    const put = await s.putBundle({ tag: "abc123", files: dist });
    expect(put.manifestDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(Object.keys(put.integrity)).toHaveLength(3);
    for (const file of dist) {
      expect(put.integrity[file.path]).toMatch(/^sha384-/);
      expect(reg.hasBlob(file.bytes)).toBe(true);
    }
    const readBack = await s.getFilesByDigest(put.manifestDigest!);
    expect(readBack).toEqual(put.integrity);
  });

  it("skips blobs the registry already has (content-addressed no-op)", async () => {
    const reg = mockRegistry();
    const s = store(reg);
    await s.putBundle({ tag: "t1", files: files(2) });
    const putsAfterFirst = reg.requests.filter(
      (r) => r.path.includes("/blobs/uploads/") && r.method === "PUT",
    ).length;
    await s.putBundle({ tag: "t2", files: files(2) });
    const putsAfterSecond = reg.requests.filter(
      (r) => r.path.includes("/blobs/uploads/") && r.method === "PUT",
    ).length;
    expect(putsAfterSecond).toBe(putsAfterFirst);
  });

  it("exists resolves tags and digests, false on misses", async () => {
    const reg = mockRegistry();
    const s = store(reg);
    const put = await s.putBundle({ tag: "tagx", files: files(1) });
    expect(await s.exists("tagx")).toBe(true);
    expect(await s.exists(put.manifestDigest!)).toBe(true);
    expect(await s.exists("sha256:" + "0".repeat(64))).toBe(false);
  });

  it("getFilesByDigest is undefined on a miss", async () => {
    const reg = mockRegistry();
    expect(await store(reg).getFilesByDigest("sha256:" + "0".repeat(64))).toBeUndefined();
  });
});

describe("putAndVerifyAgainstLegacy (the dual-write policy)", () => {
  it("passes when the pushed SRI map equals the legacy integrity map", async () => {
    const reg = mockRegistry();
    const dist = files(3);
    const integrity = Object.fromEntries(
      Object.entries(bundleConfig(dist).files).map(([path, d]) => [path, d.sri]),
    );
    const put = await putAndVerifyAgainstLegacy({
      store: store(reg),
      tag: "dir0001",
      files: dist,
      integrity,
    });
    expect(put.manifestDigest).toBeDefined();
  });

  it("fails loud when the legacy SRI map disagrees with the pushed bytes", async () => {
    const reg = mockRegistry();
    await expect(
      putAndVerifyAgainstLegacy({
        store: store(reg),
        tag: "dir0002",
        files: files(2),
        integrity: { "chunk.0.js": "sha384-bad" },
      }),
    ).rejects.toThrow(/digest mismatch/);
  });

  it("fails loud when the legacy map has a path the push does not", async () => {
    const reg = mockRegistry();
    const dist = files(1);
    const integrity = { ...bundleConfig(dist).files["chunk.0.js"]! };
    await expect(
      putAndVerifyAgainstLegacy({
        store: store(reg),
        tag: "dir0003",
        files: dist,
        integrity: { "chunk.0.js": integrity.sri, "ghost.js": integrity.sri },
      }),
    ).rejects.toThrow(/digest mismatch/);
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

  it("unknown hosts have no implicit profile — first request fails, not construction", async () => {
    const reg = mockRegistry();
    const client = new OciClient({
      url: "https://registry.example.com",
      token: "test-token",
      fetchImpl: reg.fetchImpl,
    });
    await expect(client.ping()).rejects.toThrow(/no registry profile/);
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

describe("read side (step 2)", () => {
  it("getDistFile reads one layer digest-verified, undefined for foreign paths", async () => {
    const reg = mockRegistry();
    const s = store(reg);
    const dist = files(2);
    const put = await s.putBundle({ tag: "d1", files: dist });
    const bytes = await s.getDistFile(put.manifestDigest!, "chunk.1.js");
    expect(new TextDecoder().decode(bytes!)).toBe("console.log(1)");
    expect(await s.getDistFile(put.manifestDigest!, "nope.js")).toBeUndefined();
  });

  it("selects registry+fallback when oci is configured, legacy-only otherwise", async () => {
    const legacy = {
      origin: "https://upload.example.com",
      base: "https://cdn.example.com/bundles/a/g/w/",
    };
    const withOci = resolveArtifactStore({
      oci: { url: "https://registry.example.com", token: "t" },
      account: "a",
      gateway: "g",
      workspace: "w",
      legacy,
    });
    expect("fallback" in withOci && withOci.fallback).toBeInstanceOf(LegacyUploadStore);
    const withoutOci = resolveArtifactStore({ account: "a", gateway: "g", workspace: "w", legacy });
    expect(withoutOci?.store).toBeInstanceOf(LegacyUploadStore);
    expect(resolveArtifactStore({ account: "a", gateway: "g", workspace: "w" })).toBeUndefined();
  });
});

describe("helpers", () => {
  it("reads OCI config from env", () => {
    expect(readOciEnv({})).toBeUndefined();
    expect(readOciEnv({ BOS_OCI_REGISTRY: "https://ghcr.io", BOS_OCI_TOKEN: "t" })).toEqual({
      url: "https://ghcr.io",
      token: "t",
    });
  });
});
