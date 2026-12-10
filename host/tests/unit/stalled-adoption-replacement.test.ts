import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AdoptLedger, WatchTickOutcome } from "../../src/services/snapshot-watch";
import {
  REPLACEMENT_COOLDOWN_MINUTES,
  REPLACEMENT_STALL_MINUTES,
  type ReplacementRecord,
  readReplacementRecords,
  recordReplacement,
  stalledAdoptionReplacementDue,
} from "../../src/services/stalled-adoption-replacement";

const swapFailedLedger = (streakSince: number, digest = "d1"): AdoptLedger => ({
  failureStreak: 7,
  streakDigest: digest,
  streakSince,
  lastFailure: {
    at: streakSince + 1000,
    outcome: "swap-failed",
    digest,
    message: "the candidate composition failed chain verification",
  },
});

const ledgerWithOutcome = (outcome: WatchTickOutcome): AdoptLedger => ({
  ...swapFailedLedger(0),
  lastFailure: { at: 1000, outcome, digest: "d1", message: "registry unreachable" },
});

const decide = (
  ledger: AdoptLedger,
  now: number,
  replacements: Record<string, ReplacementRecord> = {},
  stallMinutes = 30,
  cooldownMinutes = 240,
) =>
  stalledAdoptionReplacementDue({
    stallMinutes,
    cooldownMinutes,
    ledger,
    now,
    replacements,
  });

const deferOf = (
  ledger: AdoptLedger,
  now: number,
  replacements: Record<string, ReplacementRecord> = {},
) => {
  const verdict = decide(ledger, now, replacements);
  if (verdict.replace) throw new Error(`expected a defer, replaced: ${verdict.reason}`);
  return verdict.defer;
};

const replaceOf = (
  ledger: AdoptLedger,
  now: number,
  replacements: Record<string, ReplacementRecord> = {},
) => {
  const verdict = decide(ledger, now, replacements);
  if (!verdict.replace) throw new Error(`expected a replacement, deferred: ${verdict.defer}`);
  return verdict;
};

const MIN = 60_000;

describe("stalledAdoptionReplacementDue", () => {
  it("replaces a swap-failed streak past the stall threshold", () => {
    const verdict = replaceOf(swapFailedLedger(0), 45 * MIN);
    expect(verdict.digest).toBe("d1");
    expect(verdict.reason).toContain("d1");
    expect(verdict.reason).toContain("stalled");
    expect(verdict.reason).toContain("7 consecutive failed ticks");
  });

  it("the streak age crossing the threshold is the trigger", () => {
    expect(decide(swapFailedLedger(0), REPLACEMENT_STALL_MINUTES * MIN).replace).toBe(true);
    const below = deferOf(swapFailedLedger(0), REPLACEMENT_STALL_MINUTES * MIN - 1);
    expect(below).toContain("below the 30m threshold");
  });

  it("a pointer-unreachable last failure never replaces", () => {
    const defer = deferOf(ledgerWithOutcome("pointer-unreachable"), 60 * MIN);
    expect(defer).toContain("cannot prove the same pointer digest");
  });

  it("a held last failure never replaces (the reconciler's jurisdiction)", () => {
    const defer = deferOf(ledgerWithOutcome("held"), 60 * MIN);
    expect(defer).toContain("cannot prove the same pointer digest");
  });

  it("a ledger with no recorded failure defers", () => {
    const defer = deferOf(
      { failureStreak: 0, streakDigest: undefined, streakSince: undefined, lastFailure: undefined },
      60 * MIN,
    );
    expect(defer).toContain("not swap-failed");
  });

  it("a streak with no digest defers", () => {
    const ledger = { ...swapFailedLedger(0), streakDigest: undefined };
    expect(deferOf(ledger, 60 * MIN)).toContain("records no pointer digest");
  });

  it("a streak with no recorded start defers", () => {
    const ledger = { ...swapFailedLedger(0), streakSince: undefined };
    expect(deferOf(ledger, 60 * MIN)).toContain("no recorded start");
  });

  it("the same digest replaced inside the cooldown defers", () => {
    const replacedAt = 60 * MIN;
    const now = replacedAt + REPLACEMENT_COOLDOWN_MINUTES * MIN - 1;
    const defer = deferOf(swapFailedLedger(0), now, {
      d1: { pointerDigest: "d1", at: replacedAt, reason: "earlier" },
    });
    expect(defer).toContain("inside the 240m replacement cooldown");
  });

  it("the same digest replaced outside the cooldown replaces again", () => {
    const replacedAt = 0;
    const now = REPLACEMENT_COOLDOWN_MINUTES * MIN;
    const verdict = replaceOf(swapFailedLedger(0), now, {
      d1: { pointerDigest: "d1", at: replacedAt, reason: "earlier" },
    });
    expect(verdict.digest).toBe("d1");
  });

  it("a recent replacement of a different digest does not block", () => {
    const verdict = replaceOf(swapFailedLedger(0, "d2"), 45 * MIN, {
      d1: { pointerDigest: "d1", at: 44 * MIN, reason: "earlier" },
    });
    expect(verdict.digest).toBe("d2");
  });

  it("pins the stall threshold and cooldown constants", () => {
    expect(REPLACEMENT_STALL_MINUTES).toBe(30);
    expect(REPLACEMENT_COOLDOWN_MINUTES).toBe(240);
  });
});

describe("the replacement-guard record", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "replacement-guard-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("an absent record reads as none", async () => {
    expect(await readReplacementRecords({ dir })).toEqual({});
  });

  it("a recorded replacement round-trips with its digest, time and reason", async () => {
    const records = await recordReplacement(
      { pointerDigest: "d1", at: 1000, reason: "a stalled adoption" },
      { dir },
    );
    expect(records.d1).toEqual({ pointerDigest: "d1", at: 1000, reason: "a stalled adoption" });
    expect(await readReplacementRecords({ dir })).toEqual(records);
  });

  it("records for different digests coexist", async () => {
    await recordReplacement({ pointerDigest: "d1", at: 1000, reason: "first" }, { dir });
    const records = await recordReplacement(
      { pointerDigest: "d2", at: 2000, reason: "second" },
      { dir },
    );
    expect(Object.keys(records).sort()).toEqual(["d1", "d2"]);
  });

  it("an entry older than the cooldown is pruned from the record", async () => {
    await recordReplacement({ pointerDigest: "d1", at: 0, reason: "ancient" }, { dir });
    const records = await recordReplacement(
      { pointerDigest: "d2", at: (REPLACEMENT_COOLDOWN_MINUTES + 1) * MIN, reason: "fresh" },
      { dir },
    );
    expect(records.d1).toBeUndefined();
    expect(records.d2?.at).toBe((REPLACEMENT_COOLDOWN_MINUTES + 1) * MIN);
    expect(await readReplacementRecords({ dir })).toEqual(records);
  });

  it("an unreadable record reads as none and the next write restores it", async () => {
    const { writeFile: write } = await import("node:fs/promises");
    await write(path.join(dir, "replacement-guard.json"), "not json", "utf8");
    expect(await readReplacementRecords({ dir })).toEqual({});
    await recordReplacement({ pointerDigest: "d1", at: 1000, reason: "recovery" }, { dir });
    expect((await readReplacementRecords({ dir })).d1?.pointerDigest).toBe("d1");
  });
});
