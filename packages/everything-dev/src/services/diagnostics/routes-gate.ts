import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CompositionArtifacts, CompositionMap } from "./artifacts";

export interface DeclinedRouteGroup {
  readonly owner: string;
  readonly mount: string;
  readonly count: number;
  /** The owner is composed locally — this app authored the routes. */
  readonly local: boolean;
}

const NOT_DECLARED_RE = /^mount "(.+?)" is not declared/;

export function declinedRouteGroups(map: CompositionMap): DeclinedRouteGroup[] {
  const localOwners = new Set(
    map.sources.filter((source) => source.source === "local").map((source) => source.key),
  );
  const groups = new Map<string, DeclinedRouteGroup>();
  for (const claim of map.declined) {
    if (claim.cause !== "mount-not-declared") continue;
    const mount = claim.mount ?? NOT_DECLARED_RE.exec(claim.detail)?.[1];
    if (!mount) continue;
    const id = `${claim.owner}\u0000${mount}`;
    const group = groups.get(id);
    if (group) {
      groups.set(id, { ...group, count: group.count + 1 });
      continue;
    }
    groups.set(id, {
      owner: claim.owner,
      mount,
      count: 1,
      local: localOwners.has(claim.owner),
    });
  }
  return [...groups.values()].sort(
    (a, b) => a.owner.localeCompare(b.owner) || a.mount.localeCompare(b.mount),
  );
}

/**
 * The #1765 drift class: the route tree composing fewer routes than the
 * composition map carries. Counts, not path equality — mounted routes'
 * tree paths differ from the map's pre-mount paths.
 */
export function routeTreeDrift(projectDir: string, map: CompositionMap): string[] {
  const mapComposed = map.routes.filter(
    (route) =>
      route.owner !== "ui" && route.path && !route.path.includes("$") && !route.path.endsWith("/"),
  ).length;
  if (mapComposed === 0) return [];
  const routeTreePath = join(projectDir, "ui", "src", "routeTree.gen.ts");
  if (!existsSync(routeTreePath)) return [];
  const routeTree = readFileSync(routeTreePath, "utf8");
  const treeComposed = (routeTree.match(/: typeof Composed/g) ?? []).length;
  if (treeComposed >= mapComposed) return [];
  return [
    `the generated route tree composes ${treeComposed} route(s) but the composition map carries ${mapComposed} — a core-only regeneration while a dev session held the project; run bos types gen without a live session`,
  ];
}

export interface RoutesGateVerdict {
  readonly red: boolean;
  readonly detail: readonly string[];
}

/**
 * What the generated route artifacts say about this app's routes (ADR 0080
 * L2): declined claims grouped by owner and mount, plus the core route
 * tree's drift against the map. A locally composed owner's declined routes
 * fail the gate — this app authored them and they serve 404. An inherited
 * remote owner's guarded routes are information: a `simple` child declines
 * the auth plugin's mounts by design.
 */
export function routesGate(
  projectDir: string,
  artifacts: CompositionArtifacts,
): RoutesGateVerdict | null {
  const map = artifacts.map;
  if (!map) return null;
  const groups = declinedRouteGroups(map);
  const drift = routeTreeDrift(projectDir, map);
  const detail = [
    ...drift,
    ...groups.map((group) =>
      group.local
        ? `${group.owner}: ${group.count} route(s) under mount "${group.mount}", which no source declares — they serve 404; declare the mount (a pathless layout route) or move the routes`
        : `${group.owner} (inherited, remote): ${group.count} route(s) wait on mount "${group.mount}", which this app does not declare`,
    ),
  ];
  return { red: drift.length > 0 || groups.some((group) => group.local), detail };
}
