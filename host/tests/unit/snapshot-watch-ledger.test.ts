import { describe, expect, it } from "vitest";
import {
  ADOPT_ESCALATION_FAILURES,
  type AdoptLedger,
  adoptionEscalationDue,
  emptyAdoptLedger,
  recordTickOutcome,
  type TickFailure,
} from "../../src/services/snapshot-watch";

const failure = (message = "derive failed"): TickFailure => ({ digest: "d1", message });

describe("recordTickOutcome", () => {
  it("counts consecutive swap failures and keeps the last coordinates", () => {
    let ledger: AdoptLedger = { ...emptyAdoptLedger };
    ledger = recordTickOutcome(ledger, "swap-failed", failure("first"), 1000);
    ledger = recordTickOutcome(ledger, "swap-failed", failure("second"), 2000);
    expect(ledger.consecutiveFailures).toBe(2);
    expect(ledger.lastFailureAt).toBe(2000);
    expect(ledger.lastFailureMessage).toBe("second");
    expect(ledger.lastFailureDigest).toBe("d1");
    expect(ledger.lastFailureOutcome).toBe("swap-failed");
  });

  it("records pointer-unreachable ticks the same way", () => {
    const ledger = recordTickOutcome(
      { ...emptyAdoptLedger },
      "pointer-unreachable",
      { message: "registry unreachable" },
      5000,
    );
    expect(ledger.consecutiveFailures).toBe(1);
    expect(ledger.lastFailureOutcome).toBe("pointer-unreachable");
    expect(ledger.lastFailureMessage).toBe("registry unreachable");
  });

  it("a clean tick resets the streak", () => {
    const failed = recordTickOutcome({ ...emptyAdoptLedger }, "swap-failed", failure(), 1000);
    const recovered = recordTickOutcome(failed, "swapped", undefined, 2000);
    expect(recovered).toEqual(emptyAdoptLedger);
  });

  it("a held adopt is coherent-by-design and clears the failure streak", () => {
    const failed = recordTickOutcome({ ...emptyAdoptLedger }, "swap-failed", failure(), 1000);
    const held = recordTickOutcome(failed, "held", undefined, 2000);
    expect(held).toEqual(emptyAdoptLedger);
  });

  it("a clean tick on an empty ledger returns the same object (no churn)", () => {
    const ledger: AdoptLedger = { ...emptyAdoptLedger };
    expect(recordTickOutcome(ledger, "clean", undefined, 1000)).toBe(ledger);
  });
});

describe("adoptionEscalationDue", () => {
  it("fires exactly once per streak, at the threshold", () => {
    expect(ADOPT_ESCALATION_FAILURES).toBeGreaterThan(1);
    expect(adoptionEscalationDue(1)).toBe(false);
    expect(adoptionEscalationDue(ADOPT_ESCALATION_FAILURES - 1)).toBe(false);
    expect(adoptionEscalationDue(ADOPT_ESCALATION_FAILURES)).toBe(true);
    expect(adoptionEscalationDue(ADOPT_ESCALATION_FAILURES + 1)).toBe(false);
  });

  it("a recovered streak re-arms the escalation", () => {
    let ledger: AdoptLedger = { ...emptyAdoptLedger };
    for (let at = 0; at < ADOPT_ESCALATION_FAILURES; at += 1) {
      ledger = recordTickOutcome(ledger, "swap-failed", failure(`fail ${at}`), at * 1000);
    }
    expect(adoptionEscalationDue(ledger.consecutiveFailures)).toBe(true);
    ledger = recordTickOutcome(ledger, "swapped", undefined, 99_000);
    expect(adoptionEscalationDue(ledger.consecutiveFailures)).toBe(false);
  });

  it("counts mixed swap-failed and pointer-unreachable streaks toward the escalation", () => {
    let ledger: AdoptLedger = { ...emptyAdoptLedger };
    ledger = recordTickOutcome(ledger, "swap-failed", failure(), 1000);
    ledger = recordTickOutcome(ledger, "pointer-unreachable", { message: "registry down" }, 2000);
    expect(adoptionEscalationDue(ledger.consecutiveFailures)).toBe(
      ledger.consecutiveFailures === ADOPT_ESCALATION_FAILURES,
    );
    expect(ledger.consecutiveFailures).toBe(2);
  });
});
