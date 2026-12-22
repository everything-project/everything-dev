import { describe, expect, it } from "vitest";
import { gaslessKeyRemediation } from "../../src/handlers/keys";
import { formatNearBalance, isRelayerUnderfunded } from "../../src/services/diagnostics/relayer";

describe("degraded login remediation (#1736)", () => {
  it("names the relayer and the install-later steps when the relayer is known", () => {
    const steps = gaslessKeyRemediation("Relayer underfunded", {
      accountId: "abc1234567890abc.near",
      mode: "ephemeral",
      balance: "20000000000000000000000",
      network: "mainnet",
    });
    expect(steps[0]).toContain("Relayer underfunded");
    expect(steps[1]).toContain("abc1234567890abc.near");
    expect(steps[1]).toContain("ephemeral");
    expect(steps[1]).toContain("0.0200Ⓝ");
    expect(steps).toContain(
      "  bos login --key — export a NEAR signing key to ~/.near-credentials instead",
    );
    expect(steps.at(-1)).toContain("bos doctor");
  });

  it("keeps the remediation usable without relayer facts", () => {
    const steps = gaslessKeyRemediation(null, null);
    expect(steps[0]).toContain("the approval page could not add the key");
    expect(steps.some((step) => step.includes("bos login"))).toBe(true);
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
