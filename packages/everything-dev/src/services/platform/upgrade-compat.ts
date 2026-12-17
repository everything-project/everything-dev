import { compareSemver, satisfiesConstraint } from "../../utils/semver";
import type { Manifest } from "./manifest-schema";

export type UpgradeClass = "converge-only" | "rebuild-required";

export interface UpgradeVerdict {
  readonly name: string;
  readonly verdict: "tolerated" | "added" | "out-of-range" | "removed";
  readonly from?: string;
  readonly to?: string;
  readonly required?: string;
}

export interface UpgradeClassification {
  readonly upgradeClass: UpgradeClass;
  readonly floorRegression?: {
    readonly minChild: string;
    readonly servedRelease: string;
  };
  readonly verdicts: readonly UpgradeVerdict[];
  readonly offenders: readonly UpgradeVerdict[];
}

interface SharedDepPin {
  version: string;
  requiredVersion: string | boolean;
  strictVersion: boolean;
  singleton: boolean;
}

function constraintOf(pin: SharedDepPin): string | null {
  if (typeof pin.requiredVersion === "string" && pin.requiredVersion.length > 0) {
    return pin.requiredVersion;
  }
  return pin.strictVersion ? pin.version : null;
}

export function classifyUpgrade(previous: Manifest, next: Manifest): UpgradeClassification {
  const verdicts: UpgradeVerdict[] = [];
  const offenders: UpgradeVerdict[] = [];
  const names = new Set([...Object.keys(previous.sharedDeps), ...Object.keys(next.sharedDeps)]);
  for (const name of names) {
    const from = previous.sharedDeps[name];
    const to = next.sharedDeps[name];
    if (!to) {
      if (!from) continue;
      if (!from.singleton) {
        verdicts.push({ name, verdict: "tolerated", from: from.version });
        continue;
      }
      const removed: UpgradeVerdict = {
        name,
        verdict: "removed",
        from: from.version,
      };
      verdicts.push(removed);
      offenders.push(removed);
      continue;
    }
    if (!from) {
      verdicts.push({ name, verdict: "added", to: to.version });
      continue;
    }
    if (!from.singleton) {
      verdicts.push({ name, verdict: "tolerated", from: from.version, to: to.version });
      continue;
    }
    const required = constraintOf(from);
    const tolerated = required === null || satisfiesConstraint(to.version, required);
    const verdict: UpgradeVerdict = tolerated
      ? { name, verdict: "tolerated", from: from.version, to: to.version }
      : {
          name,
          verdict: "out-of-range",
          from: from.version,
          to: to.version,
          ...(required !== null ? { required } : {}),
        };
    verdicts.push(verdict);
    if (!tolerated) offenders.push(verdict);
  }
  const floorRegression =
    compareSemver(next.compat.minChild, previous.frameworkVersion) > 0
      ? { minChild: next.compat.minChild, servedRelease: previous.frameworkVersion }
      : undefined;
  const upgradeClass: UpgradeClass =
    offenders.length === 0 && floorRegression === undefined ? "converge-only" : "rebuild-required";
  return {
    upgradeClass,
    ...(floorRegression ? { floorRegression } : {}),
    verdicts,
    offenders,
  };
}
