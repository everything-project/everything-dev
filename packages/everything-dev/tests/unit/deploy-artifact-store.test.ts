import { describe, expect, it } from "vitest";
import { bundleConfig } from "../../src/services/deploy/artifact-store/bundle";
import {
  isAvailabilityError,
  OciClient,
  type OciClientOptions,
  OciError,
  ociRepoName,
  type RegistryProfile,
  readOciEnv,
} from "../../src/services/deploy/artifact-store/oci-client";
import {
  type ArtifactStore,
  LegacyUploadStore,
  OciArtifactStore,
  putAndVerifyAgainstLegacy,
  resolveArtifactStore,
  type StoreDigest,
  type StorePutResult,
} from "../../src/services/deploy/artifact-store/store";
import { mockRegistry } from "../helpers/oci-mock-registry";

const TEST_PROFILE: RegistryProfile = { auth: "bearer", gc: false, concurrency: 4 };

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
    const put: StorePutResult = await s.putBundle({ tag: "abc123", files: dist });
    const digest: StoreDigest = put.manifestDigest!;
    expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(Object.keys(put.integrity)).toHaveLength(3);
    for (const file of dist) {
      expect(put.integrity[file.path]).toMatch(/^sha384-/);
      expect(reg.hasBlob(file.bytes)).toBe(true);
    }
    const readBack = await s.getFilesByDigest(digest);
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
    expect(await s.exists(`sha256:${"0".repeat(64)}`)).toBe(false);
  });

  it("getFilesByDigest is undefined on a miss", async () => {
    const reg = mockRegistry();
    expect(await store(reg).getFilesByDigest(`sha256:${"0".repeat(64)}`)).toBeUndefined();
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
    const options: OciClientOptions = {
      url: "https://registry.example.com",
      tokenProvider: async () => {
        mints += 1;
        return "test-token";
      },
      user: "tester",
      profile: TEST_PROFILE,
    };
    const client = new OciClient({ ...options, fetchImpl: reg.fetchImpl });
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

  it("unknown hosts default to the self-hosted basic profile", () => {
    const reg = mockRegistry();
    const client = new OciClient({
      url: "https://registry.example.com",
      token: "test-token",
      fetchImpl: reg.fetchImpl,
    });
    expect(client.profile.auth).toBe("basic");
    expect(client.profile.gc).toBe(false);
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
  it("reads OCI config from env, defaulting the profile to basic", () => {
    expect(readOciEnv({})).toBeUndefined();
    expect(
      readOciEnv({ BOS_OCI_REGISTRY: "https://registry.internal", BOS_OCI_TOKEN: "t" }),
    ).toEqual({
      url: "https://registry.internal",
      token: "t",
      profile: { auth: "basic", gc: false, concurrency: 8 },
    });
    expect(
      readOciEnv({ BOS_OCI_REGISTRY: "https://registry.internal", BOS_OCI_AUTH: "bearer" }).profile
        ?.auth,
    ).toBe("bearer");
  });
});
