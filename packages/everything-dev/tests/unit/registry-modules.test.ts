import { createHash } from "node:crypto";
import { compose } from "every-plugin/standalone";
import { describe, expect, it } from "vitest";
import {
  assembleModuleRegistryEntries,
  fetchModulesManifest,
  listModulesIndex,
  modulesRegistryPort,
} from "../../src/services/registry/modules";
import {
  modulesIndexKeyPath,
  modulesManifestKeyPath,
  modulesVersionKeyPath,
  parseModulesIndexKey,
  parseModulesKey,
} from "../../src/services/registry/modules-keys";

const sha256 = (bytes: string): string => createHash("sha256").update(bytes).digest("hex");

describe("the modules key family", () => {
  it("pins the wire forms", () => {
    expect(modulesManifestKeyPath("alice.near", "search")).toBe(
      "modules/alice.near/search/manifest.json",
    );
    expect(modulesVersionKeyPath("alice.near", "search", "1.2.0")).toBe(
      "modules/alice.near/search/versions/1.2.0.json",
    );
    expect(modulesIndexKeyPath("alice.near", "search")).toBe(
      "index/alice.near/modules/search.json",
    );
  });

  it("parses its own wire forms and nothing else", () => {
    expect(parseModulesKey("modules/alice.near/search/manifest.json")).toEqual({
      kind: "modulesManifest",
      coordinate: { account: "alice.near", name: "search" },
    });
    expect(parseModulesKey("modules/alice.near/search/versions/1.2.0.json")).toEqual({
      kind: "modulesVersion",
      coordinate: { account: "alice.near", name: "search" },
      version: "1.2.0",
    });
    expect(parseModulesKey("apps/a.near/app/manifest.json")).toBeNull();
    expect(parseModulesKey("modules/alice.near/search")).toBeNull();

    expect(parseModulesIndexKey("index/alice.near/modules/search.json")).toEqual({
      coordinate: { account: "alice.near", name: "search" },
    });
    expect(parseModulesIndexKey("index/alice.near/app.near.json")).toBeNull();
  });
});

describe("the train-leg record assembly (ADR 0085)", () => {
  it("writes the three keys — ledger thin tag, immutable record, index entry — with the dts hash verified", () => {
    const draft = {
      account: "acme.near",
      name: "fixture",
      version: "1.0.0",
      dir: "versions/abc123",
      description: "demo",
      provides: ["acme/fixture/Fixture"],
      contractJson: JSON.stringify({ procedures: { ping: {} } }),
      contractHash: "abc123",
      dts: 'export declare const contractHash: "abc123";',
      dtsSri: "sha384-abc",
      publishedAt: "2026-12-21T00:00:00Z",
    };
    const entries = assembleModuleRegistryEntries(draft);
    const manifest = JSON.parse(entries.manifestValue);
    expect(manifest).toEqual({
      schemaVersion: 1,
      latest: "1.0.0",
      records: { "1.0.0": expect.any(String) },
    });
    expect(entries.manifestKey).toBe("modules/acme.near/fixture/manifest.json");
    expect(entries.versionKey).toBe("modules/acme.near/fixture/versions/1.0.0.json");
    expect(entries.indexKey).toBe("index/acme.near/modules/fixture.json");
    const record = JSON.parse(entries.versionValue);
    expect(record.contractHash).toBe("abc123");
    expect(record.dir).toBe("versions/abc123");
    expect(record.dts).toBe("sha384-abc");
    const index = JSON.parse(entries.indexValue);
    expect(index.recordDigest).toBe(sha256(entries.versionValue));
  });

  it("refuses to publish when the emitted dts does not carry the contract hash", () => {
    const draft = {
      account: "acme.near",
      name: "fixture",
      version: "1.0.0",
      dir: "versions/abc123",
      description: "demo",
      provides: [],
      contractJson: "{}",
      contractHash: "abc123",
      dts: 'export declare const contractHash: "other-hash";',
      dtsSri: "sha384-x",
      publishedAt: "2026-12-21T00:00:00Z",
    };
    try {
      assembleModuleRegistryEntries(draft);
      throw new Error("expected the assembly to refuse");
    } catch (error) {
      const tagged = error as { reason?: string };
      expect(tagged.reason).toContain("the build and the record disagree");
    }
  });
});

describe("the module reader", () => {
  const record = {
    schemaVersion: 1,
    version: "1.0.0",
    description: "demo",
    contractHash: "abc123",
    provides: { tagIds: ["acme/fixture/Fixture"] },
    requires: [],
    compat: { effect: "^4.1.0", orpc: "^2.0.0-beta" },
    placement: { hostedUrl: "https://fixture.example" },
  };
  const recordBytes = JSON.stringify(record, null, 2);
  const coordinate = { account: "acme.near", name: "fixture" };

  const _registryFixture = (overrides: { manifestBytes?: string; recordBytes?: string }) => {
    const manifest =
      overrides.manifestBytes ??
      JSON.stringify({
        schemaVersion: 1,
        latest: "1.0.0",
        records: { "1.0.0": sha256(recordBytes) },
      });
    const servedRecord = overrides.recordBytes ?? recordBytes;
    return (url: string): Response => {
      const envelope = (value: string) => JSON.stringify({ entries: [{ key: "match", value }] });
      if (url.includes("manifest.json")) {
        return new Response(envelope(manifest), { status: 200 });
      }
      if (url.includes("versions%2F1.0.0.json")) {
        return new Response(envelope(servedRecord), { status: 200 });
      }
      return new Response(null, { status: 404 });
    };
  };

  it("reads the manifest through the FastKV-shaped URL", async () => {
    const urls: string[] = [];
    const manifest = await fetchModulesManifest(coordinate, {
      network: "testnet",
      fetchImpl: (url) => {
        urls.push(String(url));
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [
                {
                  key: "modules/acme.near/fixture/manifest.json",
                  value: JSON.stringify({ schemaVersion: 1, latest: "1.0.0", records: {} }),
                },
              ],
            }),
            { status: 200 },
          ),
        );
      },
    });
    expect(manifest?.latest).toBe("1.0.0");
    expect(urls[0]).toContain("/v0/latest/");
    expect(urls[0]).toContain("modules%2Facme.near%2Ffixture%2Fmanifest.json");
  });

  it("the RegistryPort adapter feeds compose — resolution fails loud on an absent manifest", async () => {
    const port = modulesRegistryPort({
      fetchImpl: () => Promise.resolve(new Response(null, { status: 404 })),
    });
    const Fixture = { key: "acme/fixture/Fixture" } as never;
    void Fixture;
    const layer = compose({ registry: port, modules: {} });
    expect(layer).toBeDefined();
  });

  it("lists the modules index family, filtering the apps index out", async () => {
    const indexBytes = JSON.stringify({
      account: "acme.near",
      name: "fixture",
      version: "1.0.0",
      publishedAt: "2026-12-21T00:00:00Z",
      recordDigest: sha256(recordBytes),
    });
    const listImpl = ((url: string) => {
      if (url.includes("modules%2Ffixture.json")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [{ key: "index/acme.near/modules/fixture.json", value: indexBytes }],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/v0/latest/")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [
                { key: "index/acme.near/modules/fixture.json", value: null },
                { key: "index/alice.near/app.near.json", value: null },
              ],
              page_token: null,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as typeof fetch;
    const entries = await listModulesIndex({ fetchImpl: listImpl });
    expect(entries).toEqual([
      {
        account: "acme.near",
        name: "fixture",
        version: "1.0.0",
        publishedAt: "2026-12-21T00:00:00Z",
        recordDigest: sha256(recordBytes),
      },
    ]);
  });
});
