import { describe, expect, it } from "vitest";
import { resolveLogoName } from "./logo-name";

describe("resolveLogoName", () => {
  it("prefers the explicit app name", () => {
    expect(resolveLogoName("Named App", "Child App")).toBe("Named App");
  });

  it("falls back to the runtime-config name", () => {
    expect(resolveLogoName(undefined, "Child App")).toBe("Child App");
  });

  it("falls back to the static default when nothing is configured", () => {
    expect(resolveLogoName(undefined, undefined)).toBe("everything.dev");
  });
});
