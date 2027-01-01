import { describe, expect, it } from "vitest";
import { gatewayMatches, parsePublishScope, resolveScopedPublish } from "../src/relay-scope";

const DEPLOY_KEY_PERMISSIONS = { bundles: ["write"], publish: ["write"] };

describe("parsePublishScope (#1841 layer B)", () => {
  it("accepts publish write on a deploy key's permission set", () => {
    expect(parsePublishScope(DEPLOY_KEY_PERMISSIONS)).toBe(true);
    expect(parsePublishScope(JSON.stringify(DEPLOY_KEY_PERMISSIONS))).toBe(true);
  });

  it("refuses keys without the publish write action", () => {
    expect(parsePublishScope({ bundles: ["write"] })).toBe(false);
    expect(parsePublishScope({ publish: ["read"] })).toBe(false);
    expect(parsePublishScope(null)).toBe(false);
    expect(parsePublishScope(undefined)).toBe(false);
    expect(parsePublishScope("not-json")).toBe(false);
  });
});

describe("resolveScopedPublish", () => {
  it("resolves the bound account and gateway from key metadata", () => {
    expect(
      resolveScopedPublish(DEPLOY_KEY_PERMISSIONS, {
        account: "dev.everything.near",
        gateway: "everything.dev",
      }),
    ).toEqual({ account: "dev.everything.near", gateway: "everything.dev" });
    expect(
      resolveScopedPublish(
        JSON.stringify(DEPLOY_KEY_PERMISSIONS),
        JSON.stringify({ account: "a.near" }),
      ),
    ).toEqual({ account: "a.near", gateway: null });
  });

  it("returns null when publish write is missing or no account is bound", () => {
    expect(resolveScopedPublish({ bundles: ["write"] }, { account: "a.near" })).toBeNull();
    expect(resolveScopedPublish(DEPLOY_KEY_PERMISSIONS, { gateway: "everything.dev" })).toBeNull();
    expect(resolveScopedPublish(DEPLOY_KEY_PERMISSIONS, "not-json")).toBeNull();
  });
});

describe("gatewayMatches", () => {
  it("unbound keys relay from any host; bound keys match exactly or subdomain", () => {
    expect(gatewayMatches(null, "other.example")).toBe(true);
    expect(gatewayMatches(null, null)).toBe(true);
    expect(gatewayMatches("everything.dev", "everything.dev")).toBe(true);
    expect(gatewayMatches("everything.dev", "app.everything.dev")).toBe(true);
    expect(gatewayMatches("everything.dev", "everything.dev.evil.example")).toBe(false);
    expect(gatewayMatches("everything.dev", "other.example")).toBe(false);
    expect(gatewayMatches("everything.dev", null)).toBe(false);
  });
});
