import { describe, expect, it } from "vitest";
import { notFoundBody } from "../../src/routes/api";

describe("the RPC mount's 404 names the addressing rule (#1818)", () => {
  it("tells a REST-shaped RPC call how procedures are addressed", () => {
    const body = notFoundBody("/api/rpc");
    expect(body).toContain("POST /api/rpc/<pluginKey>/<procedureName>");
    expect(body).toContain('{"json": <input>}');
    expect(body).toContain("/api/rpc/<procedureName>");
    expect(body).toContain("/api/spec.json");
  });

  it("leaves the OpenAPI mount's 404 exactly as it was", () => {
    expect(notFoundBody("/api")).toBe("Not Found");
  });
});
