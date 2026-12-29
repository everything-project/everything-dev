import { describe, expect, it, vi } from "vitest";
import type {
  RegistryEntry,
  RegistryKey,
  RegistryListInput,
  RegistryListResult,
} from "../../src/services/registry/client";
import { searchRegistry } from "../../src/services/registry/search";

function listResult(entries: Array<{ key: string; value?: unknown }>): RegistryListResult {
  const mapped: RegistryEntry[] = entries.map((entry) => ({
    key: entry.key,
    value: entry.value ?? { account: "x", gateway: "y" },
    blockHeight: 1,
    blockTimestampNs: "0",
  }));
  return { entries: mapped, pageToken: null };
}

const digest = "c".repeat(64);

const manifestRecord = {
  schemaVersion: 1,
  kind: "everything-dev/app-manifest",
  generatedAt: "2026-12-29T00:00:00.000Z",
  domainSource: "authored",
  composition: [],
  listing: {
    description: "A listed demo app",
    category: "demo",
    tags: ["tiny", "demo"],
  },
  toolchain: { everythingDev: "0.0.0", everyPlugin: "0.0.0" },
  publishedAt: "2026-12-29T00:00:00.000Z",
};

function fakeClient(
  overrides: {
    list?: (input: RegistryListInput) => Promise<RegistryListResult>;
    readOrNull?: (key: RegistryKey) => Promise<unknown>;
  } = {},
) {
  return {
    read: vi.fn(async () => {
      throw new Error("not used");
    }),
    readOrNull: overrides.readOrNull ?? (async () => null as unknown),
    list: overrides.list ?? (async () => listResult([])),
    history: vi.fn(async () => []),
  };
}

describe("searchRegistry — the bos search verb's backend", () => {
  it("returns parsable rows with digest and listing from the manifest record", async () => {
    const client = fakeClient({
      list: async (input) =>
        input.keyPrefix === "index/"
          ? listResult([
              { key: "index/demo.near/demo.dev.json" },
              { key: "index/other.near/other.dev.json" },
            ])
          : listResult([]),
      readOrNull: async (key) => {
        if (key.kind === "manifest") {
          return { schemaVersion: 1, version: "1.0.0", digest: "platform", manifestRecord: digest };
        }
        if (key.kind === "manifestRecord") return manifestRecord;
        if (key.kind === "appMetadata") {
          return {
            claimedBy: "demo.near",
            title: "Demo App",
            description: null,
            repoUrl: null,
            homepageUrl: null,
            imageUrl: null,
            updatedAt: "2026-12-29T00:00:00.000Z",
          };
        }
        return null;
      },
    });

    const result = await searchRegistry(client as never, {});

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      key: "demo.near/demo.dev",
      ref: "bos://demo.near/demo.dev",
      title: "Demo App",
      digest,
      description: "A listed demo app",
      category: "demo",
      tags: ["tiny", "demo"],
    });
    expect(result.rows[0]!.manifestRecordUrl).toContain(digest);
    expect(result.nextCursor).toBeNull();
  });

  it("filters by query and category, paginates with an offset cursor", async () => {
    const client = fakeClient({
      list: async (input) =>
        input.keyPrefix === "index/"
          ? listResult([{ key: "index/a.near/a.dev.json" }, { key: "index/b.near/b.dev.json" }])
          : listResult([]),
      readOrNull: async (key) => {
        if (key.kind === "manifest") {
          return { schemaVersion: 1, version: "1.0.0", digest: "platform", manifestRecord: digest };
        }
        if (key.kind === "manifestRecord") return manifestRecord;
        if (key.kind === "appMetadata") {
          return {
            claimedBy: "x",
            title: "Demo App",
            description: "A listed demo app",
            repoUrl: null,
            homepageUrl: null,
            imageUrl: null,
            updatedAt: null,
          };
        }
        return null;
      },
    });

    const byCategory = await searchRegistry(client as never, { category: "demo", limit: 1 });
    expect(byCategory.total).toBe(2);
    expect(byCategory.rows).toHaveLength(1);
    expect(byCategory.rows[0]!.key).toBe("a.near/a.dev");
    expect(byCategory.nextCursor).toBe(1);

    const page2 = await searchRegistry(client as never, { category: "demo", cursor: 1, limit: 1 });
    expect(page2.rows[0]!.key).toBe("b.near/b.dev");
    expect(page2.nextCursor).toBeNull();

    const byQuery = await searchRegistry(client as never, { q: "demo app" });
    expect(byQuery.rows).toHaveLength(2);
    const noMatch = await searchRegistry(client as never, { q: "zzz" });
    expect(noMatch.rows).toEqual([]);
  });

  it("an app with no digest, title, or description is dropped", async () => {
    const client = fakeClient({
      list: async (input) =>
        input.keyPrefix === "index/"
          ? listResult([{ key: "index/a.near/a.dev.json" }])
          : listResult([]),
    });
    const result = await searchRegistry(client as never, {});
    expect(result.rows).toEqual([]);
    expect(result.total).toBe(0);
  });
});
