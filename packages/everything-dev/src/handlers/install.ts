import { Effect } from "effect";
import { MISSING_CONFIG_MESSAGE } from "../config";
import type { InstallResult } from "../contract";
import { NodeIoLayer } from "../services/platform/node-io";
import { ResolutionSessionService } from "../services/resolution/session";
import { installPreflightErrors, installWorkspace } from "../services/workspace/install";
import type { BosBuilder } from "./shared";

export function registerInstall(builder: BosBuilder) {
  return {
    install: builder.install.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const mode = input.check ? "check" : "full";
      if (!session?.config) {
        return {
          status: "error" as const,
          mode,
          error: MISSING_CONFIG_MESSAGE,
        } satisfies InstallResult;
      }
      const config = session.config;
      const preflight = yield* Effect.provide(
        installPreflightErrors(session.root, config),
        NodeIoLayer,
      );
      if (preflight.length > 0) {
        return {
          status: "error" as const,
          mode,
          error: preflight.join("\n"),
        } satisfies InstallResult;
      }
      return yield* Effect.tryPromise({
        try: async (): Promise<InstallResult> => {
          const result = await Effect.runPromise(
            Effect.provide(installWorkspace({ configDir: session.root, mode }), NodeIoLayer),
          );
          return {
            ...result,
            status:
              mode === "check"
                ? result.drift.length > 0
                  ? ("drift" as const)
                  : ("clean" as const)
                : ("installed" as const),
            mode,
            release: config.release ?? null,
          } satisfies InstallResult;
        },
        catch: (cause): InstallResult => ({
          status: "error",
          mode,
          error: cause instanceof Error ? cause.message : "Unknown error",
        }),
      });
    }),
  };
}
