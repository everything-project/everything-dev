import { describe, expect, it } from "vitest";

import { formatGatewayRef, parseGatewayAddress } from "../../src/ui/gateway-address";

describe("parseGatewayAddress", () => {
  it("parses a full bos:// ref", () => {
    expect(parseGatewayAddress("bos://app.near/everything.dev")).toEqual({
      accountId: "app.near",
      gatewayId: "everything.dev",
    });
  });

  it("normalizes case and strips trailing slashes", () => {
    expect(parseGatewayAddress("BOS://App.Near/Gateway.Dev/")).toEqual({
      accountId: "app.near",
      gatewayId: "gateway.dev",
    });
  });

  it("parses an account-only bos:// ref", () => {
    expect(parseGatewayAddress("bos://app.near")).toEqual({ accountId: "app.near" });
    expect(parseGatewayAddress("bos://app.near/")).toEqual({ accountId: "app.near" });
  });

  it("rejects a bos:// ref without an account", () => {
    expect(parseGatewayAddress("bos://")).toBeNull();
    expect(parseGatewayAddress("bos:///gateway")).toBeNull();
  });

  it("parses a bare account/gateway pair", () => {
    expect(parseGatewayAddress("app.near/everything.dev")).toEqual({
      accountId: "app.near",
      gatewayId: "everything.dev",
    });
  });

  it("resolves a bare gateway against the current account", () => {
    expect(
      parseGatewayAddress("pizza.com", { accountId: "app.near", gatewayId: "everything.dev" }),
    ).toEqual({ accountId: "app.near", gatewayId: "pizza.com" });
  });

  it("falls back to a host lookup when no current account exists", () => {
    expect(parseGatewayAddress("pizza.com", { accountId: null })).toEqual({
      host: "pizza.com",
    });
    expect(parseGatewayAddress("gateway", { accountId: null })).toBeNull();
  });
  it("treats a dotted single segment as a NEAR account or a host", () => {
    expect(parseGatewayAddress("app.near")).toEqual({ accountId: "app.near" });
    expect(parseGatewayAddress("app.testnet")).toEqual({ accountId: "app.testnet" });
    expect(parseGatewayAddress("pizza.com")).toEqual({ host: "pizza.com" });
  });

  it("carries the typed URL through for direct navigation", () => {
    expect(parseGatewayAddress("https://chicago.pizza.com/app")).toEqual({
      host: "chicago.pizza.com",
      url: "https://chicago.pizza.com/app",
    });
    expect(parseGatewayAddress("http://pizza.com")).toEqual({
      host: "pizza.com",
      url: "http://pizza.com",
    });
  });

  it("rejects empty, whitespace, and unsupported schemes", () => {
    expect(parseGatewayAddress("")).toBeNull();
    expect(parseGatewayAddress("   ")).toBeNull();
    expect(parseGatewayAddress("app near/gateway")).toBeNull();
    expect(parseGatewayAddress("ftp://app.near/gateway")).toBeNull();
    expect(parseGatewayAddress("not a ref")).toBeNull();
  });
});

describe("formatGatewayRef", () => {
  it("joins account and gateway", () => {
    expect(formatGatewayRef("app.near", "everything.dev")).toBe("bos://app.near/everything.dev");
  });

  it("omits an absent gateway", () => {
    expect(formatGatewayRef("app.near", null)).toBe("bos://app.near");
    expect(formatGatewayRef("app.near")).toBe("bos://app.near");
  });
});
