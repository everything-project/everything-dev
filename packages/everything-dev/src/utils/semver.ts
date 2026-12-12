import { compare, parse, type SemVer, valid } from "semver";

function parseVersion(version: string | undefined): SemVer | null {
  if (!version) return null;
  return parse(version.trim().replace(/^[\^~>=v]+/, ""));
}

/**
 * Semver-ordered comparison: -1 when `a` is older than `b`, 1 when newer, 0
 * when equal ("2.0.0-rc.9" < "2.0.0-rc.10" < "2.0.0"). Unparseable versions
 * compare as equal; a gate must never fire on versions it cannot order.
 */
export function compareSemver(a: string | undefined, b: string | undefined): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  return compare(left, right);
}

export type ParsedPlatformPin =
  | { readonly kind: "exact"; readonly release: string }
  | { readonly kind: "range"; readonly range: string };

export function parsePlatformPin(value: string): ParsedPlatformPin | null {
  const trimmed = value.trim();
  if (trimmed.startsWith("^") || trimmed.startsWith("~")) {
    const floor = trimmed.slice(1);
    return /^\d/.test(floor) && !floor.includes("+") && valid(floor)
      ? { kind: "range", range: trimmed }
      : null;
  }
  return /^\d/.test(trimmed) && valid(trimmed) ? { kind: "exact", release: trimmed } : null;
}

/**
 * Whether `version` satisfies `constraint`: exact, caret (npm semantics,
 * including 0.x: `^0.2.3` is `<0.3.0`), tilde, and `>` / `<` floors. A
 * prerelease constraint is only satisfied by prerelease versions ordering
 * `>=` it; a constraint without one is never satisfied by a prerelease
 * version. Unparseable constraints are permissive (`true`); an unverifiable
 * gate must not block.
 */
export function satisfiesConstraint(version: string, constraint: string): boolean {
  const trimmed = constraint.trim();
  if (!trimmed) return true;
  const match = /^(\^|~|<|>|=)?\s*v?(.+)$/.exec(trimmed);
  const floor = match ? parse(match[2]!) : null;
  if (!match || !floor) return true;
  const operator = match[1] ?? "";
  const comparison = compareSemver(version, floor.version);
  if (!operator || operator === "=") return comparison === 0;
  if (operator === "<") return comparison < 0;
  if (operator === ">") return comparison > 0;
  const subject = parseVersion(version);
  if (!subject) return false;
  if (floor.prerelease.length === 0 && subject.prerelease.length > 0) return false;
  if (floor.prerelease.length > 0 && subject.prerelease.length === 0) return false;
  if (comparison < 0) return false;
  if (operator === "~") {
    return subject.major === floor.major && subject.minor === floor.minor;
  }
  if (floor.major > 0) return subject.major === floor.major;
  if (floor.minor > 0) return subject.major === 0 && subject.minor === floor.minor;
  return subject.major === 0 && subject.minor === 0 && subject.patch === floor.patch;
}
