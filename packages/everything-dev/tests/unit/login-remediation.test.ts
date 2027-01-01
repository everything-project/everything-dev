import { describe, expect, it } from "vitest";
import { gaslessKeyRemediation } from "../../src/handlers/keys";
import { formatNearBalance, isRelayerUnderfunded } from "../../src/services/diagnostics/relayer";

const SITE = "https://everything.dev";

describe("degraded login remediation (#1736)", () => {
  it("names the relayer, the status endpoint, and the install-later steps when the relayer is known", () => {
    const steps = gaslessKeyRemediation(
      "Relayer underfunded",
      {
        accountId: "abc1234567890abc.near",
        mode: "ephemeral",
        balance: "20000000000000000000000",
        network: "mainnet",
      },
      SITE,
    );
    expect(steps[0]).toContain("Relayer underfunded");
    expect(steps[1]).toContain("abc1234567890abc.near");
    expect(steps[1]).toContain("ephemeral");
    expect(steps[1]).toContain("0.0200Ⓝ");
    expect(steps.some((step) => step.includes("api/auth/near/relayer-info"))).toBe(true);
    expect(steps.some((step) => step.includes("bos login"))).toBe(true);
    expect(steps.some((step) => step.includes("bos login --key"))).toBe(false);
    expect(steps.at(-1)).toContain("bos doctor");
    expect(steps.some((step) => step.includes("/settings/relayer"))).toBe(false);
  });

  it("names the authored-config surface when no relayer facts came back (#1838)", () => {
    const steps = gaslessKeyRemediation("the wallet rejected the key", null, SITE);
    expect(steps[0]).toContain("the wallet rejected the key");
    expect(steps[1]).toContain("siwn.relayer");
    expect(steps[1]).toContain("ephemeral mode needs no key secret");
    expect(steps.some((step) => step.includes("bos login"))).toBe(true);
    expect(steps.some((step) => step.includes("/settings/relayer"))).toBe(false);
  });

  it("formats balances without leaking raw yocto strings, even on garbage", () => {
    expect(formatNearBalance("1000000000000000000000000")).toBe("1.0000Ⓝ");
    expect(formatNearBalance("0")).toBe("0.0000Ⓝ");
    expect(formatNearBalance("not-a-number")).toBe("≈0Ⓝ");
  });

  it("flags underfunded relayers below the threshold", () => {
    expect(isRelayerUnderfunded("0")).toBe(true);
    expect(isRelayerUnderfunded("20000000000000000000000")).toBe(true);
    expect(isRelayerUnderfunded("100000000000000000000000")).toBe(false);
    expect(isRelayerUnderfunded("garbage")).toBe(true);
  });
});
