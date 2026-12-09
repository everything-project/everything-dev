import { describe, expect, it } from "vitest";
import {
  isRegistryStart,
  publishedSourceConflict,
  resolveStartConfigSource,
} from "../../src/services/start/source";

describe("resolveStartConfigSource", () => {
  it("an explicit config outranks the registry identity", () => {
    const source = resolveStartConfigSource(
      { configPath: "/tmp/resolved.json", account: "acc.near", domain: "gw.app" },
      { BOS_ACCOUNT: "env.near", BOS_GATEWAY: "env.app" },
    );
    expect(source).toEqual({ configPath: "/tmp/resolved.json" });
  });

  it("falls back to the registry identity from input or env", () => {
    expect(resolveStartConfigSource({}, { BOS_ACCOUNT: "a.near", BOS_GATEWAY: "b.app" })).toEqual({
      registry: { account: "a.near", domain: "b.app" },
    });
    expect(resolveStartConfigSource({ account: "a.near", domain: "b.app" }, {})).toEqual({
      registry: { account: "a.near", domain: "b.app" },
    });
  });

  it("yields a local discovery source when nothing is set", () => {
    expect(resolveStartConfigSource({}, {})).toEqual({});
  });
});

describe("isRegistryStart (localhost-origin purge gate)", () => {
  it("a registry-fetched start purges stray localhost origins", () => {
    expect(isRegistryStart({ registry: { account: "a.near", domain: "b.app" } })).toBe(true);
  });

  it("an explicit config-path start keeps its injected origins", () => {
    expect(isRegistryStart({ configPath: "/app/.bos/regression/image/config-ssr.json" })).toBe(
      false,
    );
  });

  it("a bare local start keeps its injected origins", () => {
    expect(isRegistryStart({})).toBe(false);
  });
});

describe("publishedSourceConflict (--published guard)", () => {
  it("passes a published request backed by the registry identity", () => {
    expect(
      publishedSourceConflict(true, { registry: { account: "a.near", domain: "b.app" } }),
    ).toBeNull();
  });

  it("passes anything when --published is absent", () => {
    expect(publishedSourceConflict(undefined, {})).toBeNull();
    expect(publishedSourceConflict(false, { configPath: "/x/bos.app.ts" })).toBeNull();
  });

  it("refuses --published without an identity", () => {
    expect(publishedSourceConflict(true, {})).toMatch(/needs the registry identity/);
  });

  it("refuses --published combined with an explicit config", () => {
    expect(publishedSourceConflict(true, { configPath: "/x/bos.app.ts" })).toMatch(
      /cannot combine with --config-path/,
    );
  });
});
