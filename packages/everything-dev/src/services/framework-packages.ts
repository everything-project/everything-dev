import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const FRAMEWORK_PACKAGE_NAMES = [
  "better-near-auth",
  "every-plugin",
  "everything-dev",
] as const;

export type FrameworkPackageName = (typeof FRAMEWORK_PACKAGE_NAMES)[number];

export function installedPackageDir(from: string, name: string): string | null {
  let dir = resolve(from);
  for (;;) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function frameworkRuntimeDependencies(root: string): string[] {
  const names = new Set<string>();
  for (const name of FRAMEWORK_PACKAGE_NAMES) {
    const dir = installedPackageDir(root, name);
    if (!dir) continue;
    try {
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
      };
      for (const dep of Object.keys(manifest.dependencies ?? {})) {
        if (!(FRAMEWORK_PACKAGE_NAMES as readonly string[]).includes(dep)) names.add(dep);
      }
    } catch {}
  }
  return [...names].sort();
}
