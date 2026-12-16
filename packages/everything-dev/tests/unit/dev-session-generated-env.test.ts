import { describe, expect, it } from "vitest";
import { devSessionGeneratedEnv } from "../../src/services/boot/adapters";

describe("devSessionGeneratedEnv — the session tier stamps dev-shape children (#1597)", () => {
  it("development sessions stamp BOS_DEV_SERVER onto every spawned unit", () => {
    const stamped = devSessionGeneratedEnv({ BOS_PORT: "4100" }, "development");
    expect(stamped.BOS_DEV_SERVER).toBe("1");
    expect(stamped.BOS_PORT).toBe("4100");
  });

  it("non-development sessions never stamp — build shape stays content-hashed", () => {
    for (const env of ["production", "test", undefined]) {
      expect(devSessionGeneratedEnv({ BOS_PORT: "4100" }, env).BOS_DEV_SERVER).toBeUndefined();
    }
  });

  it("stamps a copy — the caller's generated env is not mutated", () => {
    const generated = { BOS_PORT: "4100" };
    devSessionGeneratedEnv(generated, "development");
    expect(generated.BOS_DEV_SERVER).toBeUndefined();
  });
});
