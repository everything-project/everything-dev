import { describe, expect, it } from "vitest";
import {
  ADOPT_ESCALATION_FAILURES,
  type AdoptLedger,
  adoptionEscalationDue,
  emptyAdoptLedger,
  recordTickOutcome,
  type TickFailure,
} from "../../src/services/snapshot-watch";

const failure = (message = "derive failed", digest = "d1"): TickFailure => ({ digest, message });

describe("recordTickOutcome", () => {
  it("counts consecutive swap failures and keeps the last coordinates", () => {
    let ledger: AdoptLedger = { ...emptyAdoptLedger };
    ledger = recordTickOutcome(ledger, "swap-failed", failure("first"), 1000);
    ledger = recordTickOutcome(ledger, "swap-failed", failure("second"), 2000);
    expect(ledger.failureStreak).toBe(2);
    expect(ledger.streakDigest).toBe("d1");
    expect(ledger.streakSince).toBe(1000);
    expect(ledger.lastFailure?.at).toBe(2000);
    expect(ledger.lastFailure?.message).toBe("second");
    expect(ledger.lastFailure?.digest).toBe("d1");
    expect(ledger.lastFailure?.outcome).toBe("swap-failed");
  });

  it("records pointer-unreachable ticks the same way", () => {
    const ledger = recordTickOutcome(
      { ...emptyAdoptLedger },
      "pointer-unreachable",
      { message: "registry unreachable" },
      5000,
    );
    expect(ledger.failureStreak).toBe(1);
    expect(ledger.streakSince).toBe(5000);
    expect(ledger.lastFailure?.outcome).toBe("pointer-unreachable");
    expect(ledger.lastFailure?.message).toBe("registry unreachable");
  });

  it("a swap-failed tick naming a different pointer digest starts a new streak", () => {
    let ledger: AdoptLedger = { ...emptyAdoptLedger };
    ledger = recordTickOutcome(ledger, "swap-failed", failure("old pointer", "d1"), 1000);
    ledger = recordTickOutcome(ledger, "swap-failed", failure("old pointer", "d1"), 2000);
    ledger = recordTickOutcome(ledger, "swap-failed", failure("new pointer", "d2"), 3000);
    expect(ledger.failureStreak).toBe(1);
    expect(ledger.streakDigest).toBe("d2");
    expect(ledger.streakSince).toBe(3000);
    expect(ledger.lastFailure?.digest).toBe("d2");
  });

  it("a pointer-unreachable tick keeps the streak's digest and start (no re-target without evidence)", () => {
    let ledger: AdoptLedger = { ...emptyAdoptLedger };
    ledger = recordTickOutcome(ledger, "swap-failed", failure("stalled", "d1"), 1000);
    ledger = recordTickOutcome(
      ledger,
      "pointer-unreachable",
      { message: "registry unreachable" },
      2000,
    );
    expect(ledger.failureStreak).toBe(2);
    expect(ledger.streakDigest).toBe("d1");
    expect(ledger.streakSince).toBe(1000);
    expect(ledger.lastFailure?.digest).toBe("d1");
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

  it("a reset clears the streak's start along with the rest of the ledger", () => {
    const failed = recordTickOutcome({ ...emptyAdoptLedger }, "swap-failed", failure(), 1000);
    expect(failed.streakSince).toBe(1000);
    const recovered = recordTickOutcome(failed, "swapped", undefined, 2000);
    expect(recovered.failureStreak).toBe(0);
    expect(recovered.streakDigest).toBeUndefined();
    expect(recovered.streakSince).toBeUndefined();
    expect(recovered.lastFailure).toBeUndefined();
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
    expect(adoptionEscalationDue(ledger.failureStreak)).toBe(true);
    ledger = recordTickOutcome(ledger, "swapped", undefined, 99_000);
    expect(adoptionEscalationDue(ledger.failureStreak)).toBe(false);
  });

  it("counts mixed swap-failed and pointer-unreachable streaks toward the escalation", () => {
    let ledger: AdoptLedger = { ...emptyAdoptLedger };
    ledger = recordTickOutcome(ledger, "swap-failed", failure(), 1000);
    ledger = recordTickOutcome(ledger, "pointer-unreachable", { message: "registry down" }, 2000);
    expect(adoptionEscalationDue(ledger.failureStreak)).toBe(
      ledger.failureStreak === ADOPT_ESCALATION_FAILURES,
    );
    expect(ledger.failureStreak).toBe(2);
  });
});
