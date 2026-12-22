import { ACCOUNT_ID } from "./keys";

/**
 * The module registry's key family — the plan-126 wire, separate from the
 * app key union in keys.ts until the train leg folds it in (ADR 0085,
 * Proposed). Wire forms:
 *
 *   modules/<account>/<name>/manifest.json          — thin tag: version + digest
 *   modules/<account>/<name>/versions/<v>.json      — immutable record
 *   index/<account>/modules/<name>.json             — discovery entry (4
 *     segments, so the strict apps index parser of ADR 0066 rejects it —
 *     an app and a module never collide on a directory key)
 *
 * The account segment is the signing namespace's publisher; nothing that
 * reads or writes derives it from the module name.
 */

export interface ModuleCoordinate {
  readonly account: string;
  readonly name: string;
}

export type ModulesKey =
  | { readonly kind: "modulesManifest"; readonly coordinate: ModuleCoordinate }
  | {
      readonly kind: "modulesVersion";
      readonly coordinate: ModuleCoordinate;
      readonly version: string;
    }
  | {
      readonly kind: "modulesIndex";
      readonly coordinate: ModuleCoordinate;
    };

export const MODULES_MANIFEST_REL_KEY = "manifest.json";
export const MODULES_VERSIONS_DIR = "versions";
export const MODULES_INDEX_SEGMENT = "modules";

const MODULE_NAME_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

export function modulesManifestKeyPath(account: string, name: string): string {
  validateCoordinate(account, name);
  return `modules/${account}/${name}/${MODULES_MANIFEST_REL_KEY}`;
}

export function modulesVersionKeyPath(account: string, name: string, version: string): string {
  validateCoordinate(account, name);
  return `modules/${account}/${name}/${MODULES_VERSIONS_DIR}/${version}.json`;
}

export function modulesIndexKeyPath(account: string, name: string): string {
  validateCoordinate(account, name);
  return `index/${account}/${MODULES_INDEX_SEGMENT}/${name}.json`;
}

export function modulesVersionsPrefix(account: string, name: string): string {
  validateCoordinate(account, name);
  return `modules/${account}/${name}/${MODULES_VERSIONS_DIR}/`;
}

export function parseModulesKey(path: string): ModulesKey | null {
  const segments = path.split("/");
  if (segments[0] !== "modules") return null;
  if (segments.length === 4 && segments[3] === MODULES_MANIFEST_REL_KEY) {
    const account = segments[1]!;
    const name = segments[2]!;
    if (!account || !name) return null;
    return { kind: "modulesManifest", coordinate: { account, name } };
  }
  if (
    segments.length === 5 &&
    segments[3] === MODULES_VERSIONS_DIR &&
    segments[4]!.endsWith(".json")
  ) {
    const version = segments[4]!.slice(0, -".json".length);
    const account = segments[1]!;
    const name = segments[2]!;
    if (!account || !name || version.length === 0) return null;
    return { kind: "modulesVersion", coordinate: { account, name }, version };
  }
  return null;
}

export function parseModulesIndexKey(path: string): { coordinate: ModuleCoordinate } | null {
  const segments = path.split("/");
  if (
    segments.length === 4 &&
    segments[0] === "index" &&
    segments[2] === MODULES_INDEX_SEGMENT &&
    segments[3]!.endsWith(".json")
  ) {
    const account = segments[1]!;
    const name = segments[3]!.slice(0, -".json".length);
    if (!account || !name) return null;
    return { coordinate: { account, name } };
  }
  return null;
}

function validateCoordinate(account: string, name: string): void {
  const accountPattern = new RegExp(`^${ACCOUNT_ID}$`);
  if (!accountPattern.test(account)) {
    throw new Error(`invalid module publisher account: ${account}`);
  }
  if (!MODULE_NAME_PATTERN.test(name)) {
    throw new Error(`invalid module name: ${name}`);
  }
}
