import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { ClientRuntimeConfigSchema } from "../../src/types";

describe("ClientRuntimeConfigSchema.rpcBase", () => {
  it("accepts root-prefixed paths", () => {
    const decoded = Schema.decodeUnknownSync(ClientRuntimeConfigSchema)({
      env: "production",
      account: "app.near",
      networkId: "mainnet",
      assetsUrl: "/assets",
      apiBase: "/api",
      rpcBase: "/api/rpc",
    });
    expect(decoded.rpcBase).toBe("/api/rpc");
  });

  it("rejects paths missing the leading slash", () => {
    expect(() =>
      Schema.decodeUnknownSync(ClientRuntimeConfigSchema)({
        env: "production",
        account: "app.near",
        networkId: "mainnet",
        assetsUrl: "/assets",
        apiBase: "/api",
        rpcBase: "api/rpc",
      }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(ClientRuntimeConfigSchema)({
        env: "production",
        account: "app.near",
        networkId: "mainnet",
        assetsUrl: "/assets",
        apiBase: "/api",
        rpcBase: "",
      }),
    ).toThrow();
  });
});
