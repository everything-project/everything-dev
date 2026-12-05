import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export const FRAMEWORK_PACKAGE_NAMES = [
  "better-near-auth",
  "every-plugin",
  "everything-dev",
] as const;

export type FrameworkPackageName = (typeof FRAMEWORK_PACKAGE_NAMES)[number];

const require = createRequire(import.meta.url);

const resolveInstalled = (name: string, root: string): string | null => {
  try {
    return require.resolve(name, { paths: [root] });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") return null;
  }
  try {
    return require.resolve(`${name}/package.json`, { paths: [root] });
  } catch {
    return null;
  }
};

export function frameworkPackageDir(root: string, name: string): string | null {
  const resolved = resolveInstalled(name, root);
  if (!resolved) return null;
  let dir = dirname(resolved);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export function frameworkRuntimeDependencies(root: string): string[] {
  const names = new Set<string>();
  for (const name of FRAMEWORK_PACKAGE_NAMES) {
    const dir = frameworkPackageDir(root, name);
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
