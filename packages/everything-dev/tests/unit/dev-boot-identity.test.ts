import { describe, expect, it } from "vitest";
import { devRuntimeIdentityEnv } from "../../src/env/process-env";

describe("devRuntimeIdentityEnv", () => {
  it("seeds the runtime's account and gateway domain from the authored config", () => {
    expect(
      devRuntimeIdentityEnv({ account: "dev.everything.near", domain: "everything.dev" }, {}),
    ).toEqual({ BOS_ACCOUNT: "dev.everything.near", BOS_GATEWAY: "everything.dev" });
  });

  it("leaves an operator-set value alone, key by key", () => {
    expect(
      devRuntimeIdentityEnv(
        { account: "dev.everything.near", domain: "everything.dev" },
        { BOS_ACCOUNT: "operator.near" },
      ),
    ).toEqual({ BOS_GATEWAY: "everything.dev" });
    expect(
      devRuntimeIdentityEnv(
        { account: "dev.everything.near", domain: "everything.dev" },
        { BOS_GATEWAY: "operator.dev" },
      ),
    ).toEqual({ BOS_ACCOUNT: "dev.everything.near" });
    expect(
      devRuntimeIdentityEnv(
        { account: "dev.everything.near", domain: "everything.dev" },
        { BOS_ACCOUNT: "operator.near", BOS_GATEWAY: "operator.dev" },
      ),
    ).toEqual({});
  });

  it("seeds nothing for a domainless runtime — no gateway means no namespace", () => {
    expect(devRuntimeIdentityEnv({ account: "dev.everything.near" }, {})).toEqual({
      BOS_ACCOUNT: "dev.everything.near",
    });
    expect(devRuntimeIdentityEnv({}, {})).toEqual({});
  });
});
