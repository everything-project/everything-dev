import { describe, expect, it } from "vitest";
import { serializeAppDescriptorSource } from "../../src/descriptor/serialize";

const input = {
  account: "child.near",
  domain: "child.dev",
  extends: "bos://base.near/base",
  title: "Child",
  description:
    "Compose apps from micro-service plugins with their own UI and API. Extend the platform without forking, and publish signed, verifiable runtime config.",
  staging: { domain: "dev.child.dev" },
  starter: "simple" as const,
  app: {
    ui: { development: "local:ui" },
    api: {
      development: "local:api",
      variables: {
        gatewayDomains: "child.dev,dev.child.dev",
        hosting: { reconciler: { substrate: "fly" } },
      },
      secrets: ["API_DATABASE_URL", "BETTER_AUTH_SECRET"],
    },
  },
  plugins: {},
};

describe("serializeAppDescriptorSource — biome-verbatim formatting (#1717)", () => {
  const source = serializeAppDescriptorSource(input);

  it("unquotes identifier keys and keeps double-quoted strings", () => {
    expect(source).toContain('domain: "child.dev",');
    expect(source).not.toContain('"domain":');
  });

  it("collapses short members onto one line with a trailing comma", () => {
    expect(source).toContain('staging: { domain: "dev.child.dev" },');
    expect(source).toContain('ui: { path: "ui" },');
    expect(source).toContain('secrets: ["API_DATABASE_URL", "BETTER_AUTH_SECRET"],');
    expect(source).toContain("plugins: {},");
  });

  it("keeps nested objects expanded with trailing commas on every member", () => {
    expect(source).toContain("api: {");
    expect(source).toContain('hosting: { reconciler: { substrate: "fly" } },');
    expect(source).toMatch(/variables: \{\n {6}gatewayDomains/);
    expect(source).toMatch(/\n {4}\},\n {4}secrets:/);
    expect(source).toMatch(/\n {4}secrets: \["API_DATABASE_URL", "BETTER_AUTH_SECRET"\],\n {2}\},/);
  });

  it("breaks long strings after the key instead of splitting the literal", () => {
    expect(source).toContain("description:\n");
    expect(source).toMatch(/description:\n {4}"Compose apps/);
  });

  it("is idempotent — re-serializing the same config is byte-identical", () => {
    expect(serializeAppDescriptorSource(input)).toBe(source);
  });
});
