import { describe, expect, it } from "vitest";

import { mfCheckGateStatus } from "../../src/handlers/upgrade";

/**
 * `bos mf check`'s exit status (#546 fold): every side gate — the ui
 * composition compat report included — rides the conjunction, so a skewed
 * ui singleton fails the command (exit 1 via the renderer) exactly like an
 * incompatible plugin manifest. Absent side gates are vacuous.
 */
describe("mfCheckGateStatus", () => {
  it("is ok when every gate is green", () => {
    expect(
      mfCheckGateStatus({
        reportOk: true,
        uiOk: true,
        manifestOk: true,
        capabilitiesOk: true,
        consumerCapabilitiesOk: true,
      }),
    ).toBe("ok");
  });

  it("fails when the ui composition compat gate is red", () => {
    expect(
      mfCheckGateStatus({
        reportOk: true,
        uiOk: false,
        manifestOk: true,
      }),
    ).toBe("fail");
  });

  it("fails when the federation report is red even with ui green", () => {
    expect(mfCheckGateStatus({ reportOk: false, uiOk: true })).toBe("fail");
  });

  it("treats absent side gates as green", () => {
    expect(mfCheckGateStatus({ reportOk: true, uiOk: true })).toBe("ok");
    expect(mfCheckGateStatus({ reportOk: true, uiOk: true, capabilitiesOk: false })).toBe("fail");
    expect(mfCheckGateStatus({ reportOk: true, uiOk: true, consumerCapabilitiesOk: false })).toBe(
      "fail",
    );
    expect(mfCheckGateStatus({ reportOk: true, uiOk: true, manifestOk: false })).toBe("fail");
  });
});
