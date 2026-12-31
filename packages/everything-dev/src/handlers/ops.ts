import { Effect } from "effect";
import { OpsService } from "../services/ops";
import { RegistryClient } from "../services/registry/client";
import { searchRegistry } from "../services/registry/search";
import { ResolutionSessionService } from "../services/resolution/session";
import type { BosBuilder } from "./shared";

export function registerOps(builder: BosBuilder) {
  return {
    status: builder.status.effect(function* () {
      const session = yield* ResolutionSessionService;
      const ops = yield* OpsService;
      return yield* ops.status(session);
    }),

    logs: builder.logs.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const ops = yield* OpsService;
      return yield* ops.logs(input, session?.root ?? process.cwd());
    }),

    kill: builder.kill.effect(function* (_opts, input) {
      const ops = yield* OpsService;
      return yield* ops.kill(input);
    }),

    search: builder.search.effect(function* (_opts, input) {
      const client = yield* RegistryClient;
      const result = yield* Effect.tryPromise({
        try: () =>
          searchRegistry(client, {
            ...(input.query ? { q: input.query } : {}),
            ...(input.category ? { category: input.category } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          }),
        catch: (error) => error,
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed({
            rows: [],
            total: 0,
            nextCursor: null,
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
      return {
        status: "listed" as const,
        ...(input.query ? { query: input.query } : {}),
        results: result.rows,
        total: result.total,
        ...(result.nextCursor !== null ? { nextCursor: result.nextCursor } : {}),
      };
    }),
  };
}
