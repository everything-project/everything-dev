import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * SPIKE (plan 133, `BOS_VIRTUAL_ROUTES=1`): feed composed plugin routes into
 * the TanStack router generator through its `virtualRouteConfig` option, so
 * the composed paths are generated into `routeTree.gen.ts` natively — no
 * post-hoc patch, no route-tree guard.
 *
 * A virtual config REPLACES file scanning, but a `physical` subtree node
 * re-includes the core routes dir, so the config composes: core file routes +
 * one stub route file per composed plugin path. The stubs exist only so the
 * generator has a file to read per virtual node; they carry no component and
 * no guard — the composed runtime tree (constructTree) serves these paths,
 * this only widens what the generator emits for core-only fallback + types.
 */

const COMPOSED_STUB_DIR = "__composed.gen";

export interface VirtualRouteConfigResult {
  config: {
    type: "root";
    file: string;
    children: Array<
      | { type: "physical"; directory: string; pathPrefix: string }
      | { type: "route"; path: string; file: string }
    >;
  };
  stubDir: string;
  stubCount: number;
}

export const virtualRouteConfigFor = (
  coreUiWorkspaceRoot: string,
): VirtualRouteConfigResult | null => {
  const mapPath = resolve(coreUiWorkspaceRoot, "../.bos/generated/composition-map.json");
  if (!existsSync(mapPath)) return null;
  let routes: Array<{ core?: boolean; fullPath?: string; id?: string }>;
  try {
    const map = JSON.parse(readFileSync(mapPath, "utf8")) as {
      routes?: Array<{ core?: boolean; fullPath?: string; id?: string }>;
    };
    if (!Array.isArray(map.routes)) return null;
    routes = map.routes;
  } catch {
    return null;
  }

  const composed = routes.filter(
    (route) => route && route.core === false && typeof route.fullPath === "string",
  );
  if (composed.length === 0) return null;

  const routesDir = join(coreUiWorkspaceRoot, "src", "routes");
  const stubDir = join(routesDir, COMPOSED_STUB_DIR);
  mkdirSync(stubDir, { recursive: true });
  const expectedStubs = new Set(composed.map((route) => `${sanitizeStubName(route.id!)}.gen.tsx`));
  for (const route of composed) {
    const stubPath = join(stubDir, `${sanitizeStubName(route.id!)}.gen.tsx`);
    writeArtifactIfChanged(
      stubPath,
      `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute(${JSON.stringify(route.fullPath)})({});
`,
    );
  }
  for (const entry of existsSync(stubDir) ? readdirSync(stubDir) : []) {
    if (entry.endsWith(".gen.tsx") && !expectedStubs.has(entry)) {
      rmSync(join(stubDir, entry));
    }
  }

  return {
    config: {
      type: "root",
      file: "__root.tsx",
      children: [
        { type: "physical", directory: ".", pathPrefix: "" },
        ...composed.map((route) => ({
          type: "route" as const,
          path: route.fullPath!,
          file: `${COMPOSED_STUB_DIR}/${sanitizeStubName(route.id!)}.gen.tsx`,
        })),
      ],
    },
    stubDir,
    stubCount: composed.length,
  };
};

const sanitizeStubName = (id: string): string => id.replace(/[^a-zA-Z0-9_-]/g, "_");

const writeArtifactIfChanged = (path: string, content: string): void => {
  if (existsSync(path) && readFileSync(path, "utf8") === content) return;
  writeFileSync(path, content);
};
