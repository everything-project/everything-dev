import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const FRAMEWORK_PACKAGE_NAMES = [
  "better-near-auth",
  "every-plugin",
  "everything-dev",
] as const;

type FrameworkPackageName = (typeof FRAMEWORK_PACKAGE_NAMES)[number];

/**
 * The framework packages a fresh child installs and tracks directly — the
 * release train also publishes better-near-auth, but it rides inside the auth
 * plugin rather than the child's root manifest, so version checks, dist
 * staleness, the child's update tags, and the pre-approved agent-skill set
 * key on this pair, not the full release set.
 */
export const CHILD_FRAMEWORK_PACKAGE_NAMES = [
  "everything-dev",
  "every-plugin",
] as const satisfies readonly FrameworkPackageName[];

interface FrameworkPackageRequirement {
  readonly name: string;
  readonly from: string;
  readonly requiredBy?: string;
}

const isFrameworkPackageName = (name: string): name is FrameworkPackageName =>
  (FRAMEWORK_PACKAGE_NAMES as readonly string[]).includes(name);

const realDir = (dir: string): string => {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
};

export function installedPackageDir(from: string, name: string): string | null {
  let dir = realDir(from);
  for (;;) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

const manifestDependencies = (dir: string): string[] => {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    return Object.keys(manifest.dependencies ?? {});
  } catch {
    return [];
  }
};

const appDependencies = (root: string): string[] => {
  try {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ];
  } catch {
    return [];
  }
};

export function frameworkPackageRequirements(root: string): FrameworkPackageRequirement[] {
  const declared = appDependencies(root).filter(isFrameworkPackageName);
  const requirements: FrameworkPackageRequirement[] = declared.map((name) => ({
    name,
    from: root,
  }));
  const seen = new Set<string>(declared);
  for (const name of declared) {
    const dir = installedPackageDir(root, name);
    if (!dir) continue;
    for (const dependency of manifestDependencies(dir)) {
      if (seen.has(dependency)) continue;
      seen.add(dependency);
      requirements.push({ name: dependency, from: dir, requiredBy: name });
    }
  }
  return requirements;
}
