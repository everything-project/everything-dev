import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { logger } from "../utils/logger";
import type { AdoptLedger } from "./snapshot-watch";

export const REPLACEMENT_STALL_MINUTES = 30;
export const REPLACEMENT_COOLDOWN_MINUTES = 240;

export interface ReplacementRecord {
  pointerDigest: string;
  at: number;
  reason: string;
}

export interface StalledAdoptionReplacementInput {
  stallMinutes: number;
  cooldownMinutes: number;
  ledger: AdoptLedger;
  now: number;
  replacements: Readonly<Record<string, ReplacementRecord>>;
}

export type StalledAdoptionReplacementVerdict =
  | { replace: true; digest: string; reason: string }
  | { replace: false; defer: string };

export const stalledAdoptionReplacementDue = (
  input: StalledAdoptionReplacementInput,
): StalledAdoptionReplacementVerdict => {
  const { ledger } = input;
  const lastFailure = ledger.lastFailure;
  if (lastFailure === undefined || lastFailure.outcome !== "swap-failed") {
    return {
      replace: false,
      defer:
        "the last failed tick is not swap-failed — a pointer-unreachable streak cannot prove the same pointer digest, and an external outage has nothing to converge toward",
    };
  }
  const digest = ledger.streakDigest;
  if (digest === undefined) {
    return { replace: false, defer: "the failure streak records no pointer digest" };
  }
  if (ledger.streakSince === undefined) {
    return { replace: false, defer: "the failure streak has no recorded start" };
  }
  const ageMin = (input.now - ledger.streakSince) / 60_000;
  if (ageMin < input.stallMinutes) {
    return {
      replace: false,
      defer: `the stalled adoption is ${ageMin.toFixed(1)}m old, below the ${input.stallMinutes}m threshold`,
    };
  }
  const last = input.replacements[digest];
  if (last !== undefined && input.now - last.at < input.cooldownMinutes * 60_000) {
    return {
      replace: false,
      defer: `${digest} was replaced ${((input.now - last.at) / 60_000).toFixed(1)}m ago, inside the ${input.cooldownMinutes}m replacement cooldown`,
    };
  }
  return {
    replace: true,
    digest,
    reason:
      `a stalled adoption of ${digest} — the published pointer failed to adopt for ` +
      `${Math.round(ageMin)}m over ${ledger.failureStreak} consecutive failed ticks ` +
      `(last: ${lastFailure.message ?? "no detail"}); the instance replaces itself so the ` +
      `supervisor boots the published generation whole — a failed boot means the pointer itself is bad`,
  };
};

const ReplacementGuardSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("everything-dev/replacement-guard"),
  replacements: z.record(z.string().min(1), z.object({ at: z.number(), reason: z.string() })),
});

type ReplacementGuard = z.infer<typeof ReplacementGuardSchema>;

const guardOf = (records: Readonly<Record<string, ReplacementRecord>>): ReplacementGuard => ({
  schemaVersion: 1,
  kind: "everything-dev/replacement-guard",
  replacements: Object.fromEntries(
    Object.entries(records).map(([digest, record]) => [
      digest,
      { at: record.at, reason: record.reason },
    ]),
  ),
});

const hostStateDir = (input?: { dir?: string }): string =>
  path.resolve(
    input?.dir ?? process.env.BOS_HOST_STATE_DIR ?? path.join(process.cwd(), ".bos", "host"),
  );

const guardPath = (input?: { dir?: string }): string =>
  path.join(hostStateDir(input), "replacement-guard.json");

export const readReplacementRecords = async (input?: {
  dir?: string;
}): Promise<Record<string, ReplacementRecord>> => {
  let bytes: string;
  try {
    bytes = await readFile(guardPath(input), "utf8");
  } catch {
    return {};
  }
  let guard: ReplacementGuard;
  try {
    guard = ReplacementGuardSchema.parse(JSON.parse(bytes));
  } catch {
    logger.warn(
      `[StalledAdoptionReplacement] the replacement-guard record at ${guardPath(input)} is unreadable — proceeding as if no replacement ran`,
    );
    return {};
  }
  const records: Record<string, ReplacementRecord> = {};
  for (const [digest, entry] of Object.entries(guard.replacements)) {
    records[digest] = { pointerDigest: digest, at: entry.at, reason: entry.reason };
  }
  return records;
};

const pruneRecords = (
  records: Record<string, ReplacementRecord>,
  now: number,
  cooldownMinutes: number,
): Record<string, ReplacementRecord> => {
  const horizon = now - cooldownMinutes * 60_000;
  return Object.fromEntries(Object.entries(records).filter(([, record]) => record.at >= horizon));
};

export const recordReplacement = async (
  record: ReplacementRecord,
  input?: { dir?: string },
): Promise<Record<string, ReplacementRecord>> => {
  const records = pruneRecords(
    { ...(await readReplacementRecords(input)), [record.pointerDigest]: record },
    record.at,
    REPLACEMENT_COOLDOWN_MINUTES,
  );
  const target = guardPath(input);
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  await writeFile(temp, `${JSON.stringify(guardOf(records), null, 2)}\n`, "utf8");
  await rename(temp, target);
  return records;
};
