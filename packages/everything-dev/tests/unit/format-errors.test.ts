import { describe, expect, it } from "vitest";
import { formatUnknownError } from "../../src/utils/errors";

describe("formatUnknownError — oRPC validation issues (#1715)", () => {
  it("renders the schema issue paths beside the generic message", () => {
    const rendered = formatUnknownError({
      message: "Input validation failed",
      data: {
        issues: [
          { path: ["overrides", 0], message: 'Invalid input: expected one of "ui" | "api"' },
          { path: ["level"], message: "Invalid input" },
        ],
      },
    });
    expect(rendered).toContain("Input validation failed");
    expect(rendered).toContain("overrides.0:");
    expect(rendered).toContain("level:");
  });

  it("caps the issue list and counts the rest", () => {
    const issues = Array.from({ length: 7 }, (_, i) => ({ path: [`f${i}`], message: "bad" }));
    const rendered = formatUnknownError({ message: "Input validation failed", data: { issues } });
    expect(rendered).toContain("f4: bad");
    expect(rendered).toContain("(+2 more)");
    expect(rendered).not.toContain("f5: bad");
  });

  it("leaves non-validation errors untouched", () => {
    expect(formatUnknownError({ message: "boom" })).toBe("boom");
    expect(formatUnknownError({ message: "boom", data: {} })).toBe("boom");
    expect(formatUnknownError({ message: "boom", data: { issues: [] } })).toBe("boom");
  });
});
