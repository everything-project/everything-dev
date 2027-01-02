import { Effect } from "effect";
import { OpsService } from "../services/ops";
import { ProcessesService } from "../services/processes/service";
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

    session: builder.session.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const ops = yield* OpsService;
      const processes = yield* ProcessesService;
      const root = session?.root ?? process.cwd();
      type Captured<T> = { ok: true; value: T } | { ok: false; error: string };
      const capture = <A, E>(
        effect: Effect.Effect<A, E, never>,
      ): Effect.Effect<Captured<A>, never, never> =>
        effect.pipe(
          Effect.map((value) => ({ ok: true as const, value })),
          Effect.catch((error) =>
            Effect.succeed({
              ok: false as const,
              error: (error as { message?: string }).message ?? String(error),
            }),
          ),
        );
      // KEEP (review of plan 134): ops.status/ops.logs never fail their
      // channel — they convert every failure into a payload. A leg fails when
      // its capture fails OR its payload says so.
      const project = yield* capture(ops.status(session));
      const processList = yield* capture(
        processes.list.pipe(Effect.map((entries) => ({ status: "ok" as const, entries }))),
      );
      const log = yield* capture(ops.logs({ tail: input.tail }, root));
      const projectFailed = !project.ok || project.value.status === "error";
      const processFailed = !processList.ok;
      const failures = [
        ...(projectFailed ? ["project"] : []),
        ...(processFailed ? ["processes"] : []),
        ...(!log.ok ? ["logs"] : []),
      ];
      if (failures.length === 3) {
        const firstError = !project.ok
          ? project.error
          : !processList.ok
            ? processList.error
            : !log.ok
              ? log.error
              : "session state unavailable";
        return { status: "error" as const, error: (firstError ?? "").slice(0, 500) };
      }
      return {
        status: failures.length > 0 ? ("partial" as const) : ("ok" as const),
        ...(failures.length > 0 ? { error: `failed: ${failures.join(", ")}` } : {}),
        ...(project.ok ? { project: project.value } : {}),
        ...(processList.ok ? { processes: processList.value } : {}),
        ...(log.ok ? { logFile: log.value.logFile, logLines: log.value.lines } : {}),
      };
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
