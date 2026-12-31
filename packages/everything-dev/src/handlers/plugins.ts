import { Effect, Result } from "effect";
import { PluginAdminService } from "../services/plugins-admin";
import { ResolutionSessionService } from "../services/resolution/session";
import { formatUnknownError } from "../utils/errors";
import type { BosBuilder } from "./shared";

export function registerPlugins(builder: BosBuilder) {
  return {
    pluginAdd: builder.pluginAdd.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const admin = yield* PluginAdminService;
      const added = yield* Effect.result(admin.add(session, input));
      if (Result.isFailure(added)) {
        return {
          status: "error" as const,
          key: input.key ?? "unknown",
          error: formatUnknownError(added.failure.cause ?? added.failure),
        };
      }
      return added.success;
    }),

    pluginRemove: builder.pluginRemove.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const admin = yield* PluginAdminService;
      const removed = yield* Effect.result(admin.remove(session, input));
      if (Result.isFailure(removed)) {
        return {
          status: "error" as const,
          key: input.key ?? "unknown",
          error: formatUnknownError(removed.failure.cause ?? removed.failure),
        };
      }
      return removed.success;
    }),

    pluginList: builder.pluginList.effect(function* () {
      const session = yield* ResolutionSessionService;
      const admin = yield* PluginAdminService;
      const plugins = yield* admin.list(session);
      return {
        status: "listed" as const,
        plugins,
      };
    }),

    pluginPublish: builder.pluginPublish.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const admin = yield* PluginAdminService;
      const published = yield* Effect.result(admin.publish(session, input));
      if (Result.isFailure(published)) {
        return {
          status: "error" as const,
          key: input.key ?? "unknown",
          error: formatUnknownError(published.failure.cause ?? published.failure),
        };
      }
      return published.success;
    }),
  };
}
