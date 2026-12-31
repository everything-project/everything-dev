import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Result, Schedule, Schema, type Scope } from "effect";
import { type ComposedRoute, ComposedRouteSchema } from "../codegen/composition-map-schema";
import { widenRouteTreeWithComposedRoutes } from "../codegen/route-tree-composed";
import type { LogPipeline } from "./logs";

const WIDENING_BEGIN_MARKER = "/* ==== composed-plugin-route widening: BEGIN ====";
const ROUTE_TREE_GUARD_POLL_MS = 1_000;

const ComposedRouteMapSchema = Schema.Struct({
  routes: Schema.Array(ComposedRouteSchema),
});

const readComposedRoutes = (configDir: string): ComposedRoute[] => {
  const mapPath = join(configDir, ".bos", "generated", "composition-map.json");
  if (!existsSync(mapPath)) return [];
  try {
    // KEEP (#1943 review): decode via the composition-map schema — a map-shape
    // rename must fail here, not degrade into an empty route set.
    const decoded = Schema.decodeUnknownResult(ComposedRouteMapSchema)(
      JSON.parse(readFileSync(mapPath, "utf8")),
    );
    if (Result.isFailure(decoded)) return [];
    return decoded.success.routes.filter((route) => route && route.core === false);
  } catch {
    return [];
  }
};

const uiLocalPathOf = (
  services: Map<string, { source?: string; localPath?: string }>,
): string | null => {
  const descriptor = services.get("ui");
  if (!descriptor || descriptor.source !== "local" || !descriptor.localPath) return null;
  return descriptor.localPath;
};

type RouteTreeGuardTick = { rewidened: boolean };

/**
 * One settle step of the route-tree guard (#1943): the ui dev server's
 * TanStack router plugin regenerates routeTree.gen.ts from the core routes
 * dir alone on compile and on every route-file HMR — silently discarding the
 * composed-plugin-route widening block (ADR 0067). When the persisted
 * composition map carries non-core routes and the tree has lost its widening,
 * re-apply it from the map. Advisory: the next boot / `bos check --leg
 * manifest` regenerates the map and re-widens regardless.
 */
export const routeTreeGuardTick = (input: {
  configDir: string;
  services: Map<string, { source?: string; localPath?: string }>;
}): RouteTreeGuardTick | null => {
  const routes = readComposedRoutes(input.configDir);
  if (routes.length === 0) return null;
  const uiLocalPath = uiLocalPathOf(input.services);
  if (!uiLocalPath) return null;
  const treePath = join(uiLocalPath, "src", "routeTree.gen.ts");
  if (!existsSync(treePath)) return null;
  let source: string;
  try {
    source = readFileSync(treePath, "utf8");
  } catch {
    return null;
  }
  if (source.includes(WIDENING_BEGIN_MARKER)) return { rewidened: false };
  const result = widenRouteTreeWithComposedRoutes(uiLocalPath, routes);
  if (result === null || result.nodes === 0) return null;
  return { rewidened: true };
};

export const forkRouteTreeGuard = (input: {
  configDir: string;
  services: Map<string, { source?: string; localPath?: string }>;
  runtimeEnv: string;
  pipeline: LogPipeline;
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    if (input.runtimeEnv !== "development") return;
    yield* Effect.forkScoped(
      Effect.repeat(
        Effect.gen(function* () {
          const tick = yield* Effect.sync(() => routeTreeGuardTick(input)).pipe(
            Effect.catchDefect((defect) => {
              input.pipeline.ingest({
                source: "dev",
                line: `route-tree guard tick failed: ${defect instanceof Error ? defect.message : String(defect)}`,
                level: "warn",
              });
              input.pipeline.flushSource("dev");
              return Effect.succeed(null);
            }),
          );
          if (tick?.rewidened) {
            input.pipeline.ingest({
              source: "dev",
              line: "routeTree.gen.ts lost the composed-route widening (route HMR) — re-applied from the composition map",
              level: "warn",
            });
            input.pipeline.flushSource("dev");
          }
        }),
        Schedule.spaced(`${ROUTE_TREE_GUARD_POLL_MS} millis`),
      ).pipe(Effect.asVoid),
    );
  });
