import { Effect, Result } from "effect";
import { MISSING_CONFIG_MESSAGE } from "../config";
import type { InstallResult } from "../contract";
import { NodeIoLayer } from "../services/platform/node-io";
import { ResolutionSessionService } from "../services/resolution/session";
import { installPreflightErrors, installWorkspace } from "../services/workspace/install";
import { formatUnknownError } from "../utils/errors";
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
      const preflightResult = yield* Effect.result(
        Effect.provide(installPreflightErrors(session.root, config), NodeIoLayer),
      );
      if (Result.isFailure(preflightResult)) {
        return {
          status: "error",
          mode,
          error: formatUnknownError(preflightResult.failure),
        } satisfies InstallResult;
      }
      const preflight = preflightResult.success;
      if (preflight.length > 0) {
        return {
          status: "error" as const,
          mode,
          error: preflight.join("\n"),
        } satisfies InstallResult;
      }
      const installed = yield* Effect.result(
        Effect.tryPromise({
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
          catch: (cause): Error =>
            cause instanceof Error ? cause : new Error(formatUnknownError(cause)),
        }),
      );
      if (Result.isFailure(installed)) {
        return {
          status: "error",
          mode,
          error: installed.failure.message,
        } satisfies InstallResult;
      }
      return installed.success;
    }),
  };
}
