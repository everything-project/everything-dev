import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ComposedRoute } from "../../src/services/codegen/composition-map-schema";
import { routeTreeGuardTick } from "../../src/services/dev/route-tree-guard";

const STOCK_TREE = `import { createRoute } from "@tanstack/react-router";
import { rootRoute } from "./root";

const AuthRoute = createRoute({
  id: "/auth",
  path: "/auth",
  getParentRoute: () => rootRoute,
});

export const routeTree = rootRoute.addChildren([AuthRoute]);

export interface FileRoutesByFullPath {
  "/auth": typeof AuthRoute,
}
export interface FileRoutesByTo {
  "/auth": typeof AuthRoute,
}
export interface FileRoutesById {
  __root__: typeof rootRoute,
  "/auth": typeof AuthRoute,
}
export interface FileRouteTypes {
  fullPaths:
    | "/auth"
  to:
    | "/auth"
  id:
    | "__root__"
    | "/auth"
  fileRoutesByFullPath: FileRoutesByFullPath
  fileRoutesByTo: FileRoutesByTo
  fileRoutesById: FileRoutesById
}
`;

const composedRoute = (overrides: Partial<ComposedRoute> = {}): ComposedRoute => ({
  id: "/settings",
  owner: "auth",
  mount: "auth",
  type: "route",
  path: "/settings",
  parentId: null,
  fullPath: "/settings",
  core: false,
  nav: null,
  ...overrides,
});

const createdDirs: string[] = [];
function setup(options: { tree?: string; mapRoutes?: ComposedRoute[] | null } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "route-tree-guard-"));
  createdDirs.push(dir);
  const uiDir = join(dir, "ui");
  mkdirSync(join(uiDir, "src"), { recursive: true });
  writeFileSync(join(uiDir, "src", "routeTree.gen.ts"), options.tree ?? STOCK_TREE);
  if (options.mapRoutes !== null) {
    mkdirSync(join(dir, ".bos", "generated"), { recursive: true });
    writeFileSync(
      join(dir, ".bos", "generated", "composition-map.json"),
      `${JSON.stringify({ routes: options.mapRoutes ?? [composedRoute()] }, null, 2)}\n`,
    );
  }
  return dir;
}

const services = (configDir: string) =>
  new Map([["ui", { source: "local", localPath: join(configDir, "ui") }]]);

afterEach(() => {
  for (const dir of createdDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("routeTreeGuardTick", () => {
  it("re-widens a tree that lost the widening block, then no-ops", () => {
    const configDir = setup();
    const first = routeTreeGuardTick({ configDir, services: services(configDir) });
    expect(first).toEqual({ rewidened: true });
    const tree = readFileSync(join(configDir, "ui", "src", "routeTree.gen.ts"), "utf8");
    expect(tree).toContain("composed-plugin-route widening: BEGIN");
    expect(tree).toContain('"/settings": typeof ComposedAuthSettingsRoute,');
    const second = routeTreeGuardTick({ configDir, services: services(configDir) });
    expect(second).toEqual({ rewidened: false });
  });

  it("does nothing when the composition map has no non-core routes", () => {
    const configDir = setup({ mapRoutes: [composedRoute({ core: true })] });
    expect(routeTreeGuardTick({ configDir, services: services(configDir) })).toBeNull();
  });

  it("does nothing when the map is missing", () => {
    const configDir = setup({ mapRoutes: null });
    expect(routeTreeGuardTick({ configDir, services: services(configDir) })).toBeNull();
  });

  it("does nothing when the core ui is not local", () => {
    const configDir = setup();
    const remote = new Map([["ui", { source: "remote", localPath: undefined }]]);
    expect(routeTreeGuardTick({ configDir, services: remote })).toBeNull();
  });
});
