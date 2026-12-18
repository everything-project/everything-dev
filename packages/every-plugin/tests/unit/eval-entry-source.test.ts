import { describe, expect, it } from "vitest";
import { evalEntrySource } from "../../src/integrity";

describe("evalEntrySource", () => {
  it("returns the container the source registered on the MF global", () => {
    const source = `globalThis["__FEDERATION_testremote:custom__"] = { get: () => "g", init: () => {} };`;
    const out = evalEntrySource(source, {
      entry: "https://cdn.example/bundles/remoteEntry.js",
      name: "testremote",
    });
    expect(out).toHaveProperty("get");
    expect(out).toHaveProperty("init");
  });

  it("falls back to module.exports when no MF global was assigned", () => {
    const out = evalEntrySource("module.exports = { marker: true };", {
      entry: "https://cdn.example/bundles/remoteEntry.js",
      name: "fallbackremote",
    });
    expect(out).toEqual({ marker: true });
  });

  it("honors an explicit entryGlobalName", () => {
    const source = `globalThis["custom_container_name"] = { marker: "global" };`;
    const out = evalEntrySource(source, {
      entry: "https://cdn.example/remoteEntry.js",
      name: "namedremote",
      entryGlobalName: "custom_container_name",
    });
    expect(out).toEqual({ marker: "global" });
  });

  it("resolves require against node builtins from the process-anchored base", () => {
    const out = evalEntrySource(
      "module.exports = typeof require('node:crypto').createHash === 'function';",
      {
        entry: "https://cdn.example/remoteEntry.js",
        name: "requireremote",
      },
    );
    expect(out).toBe(true);
  });

  it("derives __dirname and __filename from the entry URL path", () => {
    const out = evalEntrySource("module.exports = [__dirname, __filename];", {
      entry: "https://cdn.example/bundles/deep/remoteEntry.js",
      name: "dirremote",
    });
    expect(out).toEqual(["/bundles/deep", "remoteEntry.js"]);
  });
});
