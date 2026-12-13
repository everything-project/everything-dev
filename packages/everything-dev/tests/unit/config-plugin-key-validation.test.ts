import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { decodeBosConfig } from "../../src/services/resolution/parse";
import { RuntimeConfigSchema } from "../../src/types";

const validKey = "my-plugin.v2";

describe("plugin key validation (SEC-01/07 chokepoint)", () => {
  it("accepts well-formed keys in bos.config plugins", () => {
    const parsed = decodeBosConfig({
      account: "test.near",
      app: {
        host: { development: "./host", production: "host.near" },
        ui: { development: "./ui", production: "ui.near" },
        api: { development: "./api", production: "api.near" },
      },
      plugins: { [validKey]: "local:plugins/x" },
    });
    expect(parsed.plugins?.[validKey]).toBeDefined();
  });

  it("rejects shell-metacharacter keys at the config boundary", () => {
    for (const bad of ["a;b", "a b", 'a"b', "a/b/c", "a$b", "`x`"]) {
      expect(() =>
        decodeBosConfig({
          account: "test.near",
          app: {
            host: { development: "./host", production: "host.near" },
            ui: { development: "./ui", production: "ui.near" },
            api: { development: "./api", production: "api.near" },
          },
          plugins: { [bad]: "local:plugins/x" },
        }),
      ).toThrow();
    }
  });

  it("runtime-tree plugin records accept well-formed keys — hostile keys cannot reach it (the door rejects them at parse)", () => {
    const decodeRuntime = Schema.decodeUnknownSync(RuntimeConfigSchema);
    const runtime = {
      env: "development",
      account: "test.near",
      networkId: "mainnet",
      host: {
        name: "host",
        source: "remote",
        url: "https://x",
        entry: "https://x/mf-manifest.json",
      },
      ui: { name: "ui", source: "remote", url: "https://x", entry: "https://x/mf-manifest.json" },
      api: {
        name: "api",
        source: "remote",
        url: "https://x",
        entry: "https://x/mf-manifest.json",
      },
      plugins: {
        "my-plugin.v2_x": {
          name: "my-plugin",
          source: "remote",
          url: "https://x",
          entry: "https://x/mf-manifest.json",
        },
      },
    };
    const decoded = decodeRuntime(runtime);
    expect(Object.keys(decoded.plugins ?? {})).toEqual(["my-plugin.v2_x"]);
  });
});
