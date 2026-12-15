import type { RuntimePluginConfig } from "everything-dev/types";
import { describe, expect, it } from "vitest";
import { pluginRemoteEntryUrl } from "../../src/services/plugins";

const plugin = (overrides: Partial<RuntimePluginConfig> = {}): RuntimePluginConfig =>
  ({
    name: "ai-plugin",
    url: "http://localhost:3011",
    entry: "http://localhost:3011/mf-manifest.json",
    source: "local",
    ...overrides,
  }) as RuntimePluginConfig;

describe("pluginRemoteEntryUrl", () => {
  it("loads a dev node container through its manifest", () => {
    expect(pluginRemoteEntryUrl(plugin(), "ai", "development")).toBe(
      "http://localhost:3011/mf-manifest.json",
    );
  });

  it("resolves a manifest entry carried as a path against the remote url", () => {
    expect(pluginRemoteEntryUrl(plugin({ entry: "/mf-manifest.json" }), "ai", "development")).toBe(
      "http://localhost:3011/mf-manifest.json",
    );
  });

  it("loads an unpinned production bundle through its manifest", () => {
    expect(
      pluginRemoteEntryUrl(
        plugin({
          url: "https://cdn.example.com/bundles/ai",
          entry: "https://cdn.example.com/bundles/ai/mf-manifest.json",
          source: "remote",
        }),
        "ai",
        "production",
      ),
    ).toBe("https://cdn.example.com/bundles/ai/mf-manifest.json");
  });

  it("prefers the pinned hashed entry", () => {
    expect(
      pluginRemoteEntryUrl(
        plugin({ entryUrl: "https://cdn.example.com/bundles/ai/remoteEntry.8f3a1b2c.js" }),
        "ai",
        "production",
      ),
    ).toBe("https://cdn.example.com/bundles/ai/remoteEntry.8f3a1b2c.js");
  });
});
