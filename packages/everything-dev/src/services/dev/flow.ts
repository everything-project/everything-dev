import { Context, Effect, Layer, References } from "effect";
import { MISSING_CONFIG_MESSAGE } from "../../config";
import type { DevOptions, DevResult, PhaseTiming, StartOptions, StartResult } from "../../contract";
import { ProjectEnvLive } from "../../env/project-env";
import { PortAllocatorLive } from "../../infra/ports";
import { openResolution, type ResolutionSession } from "../resolution/session";
import { startBootstrap } from "../start/boot";
import { devBootstrap } from "./boot";
import { captureEffectLog, resolveDevLogLevel, setPipelineLogLevel } from "./effect-log";
import { toEffectLogLevel } from "./logs";

const bootstrapLayers = Layer.mergeAll(ProjectEnvLive, PortAllocatorLive);

export class DevFlowService extends Context.Service<
  DevFlowService,
  {
    dev: (session: ResolutionSession | null, input: DevOptions) => Effect.Effect<DevResult, never>;
    start: (
      session: ResolutionSession | null,
      input: StartOptions,
    ) => Effect.Effect<StartResult, never>;
  }
>()("bos/DevFlowService") {
  static Live = Layer.succeed(
    DevFlowService,
    DevFlowService.of({
      dev: (session, input) =>
        Effect.gen(function* () {
          const devTimings: PhaseTiming[] = [];
          const resolvedLevel = resolveDevLogLevel(input.logLevel);
          setPipelineLogLevel(resolvedLevel);
          captureEffectLog();

          const outcome = yield* devBootstrap({ session }, input, devTimings).pipe(
            Effect.provideService(References.MinimumLogLevel, toEffectLogLevel(resolvedLevel)),
            Effect.provide(bootstrapLayers),
            Effect.catchTags({
              DevConfigMissing: () => Effect.succeed({ failed: MISSING_CONFIG_MESSAGE }),
              DevProxyMissing: () =>
                Effect.succeed({
                  failed: "No valid proxy URL configured in the authored config",
                }),
              DevPreflightFailed: (error) =>
                Effect.succeed({ failed: `Infra preflight failed: ${error.messages.join("; ")}` }),
              InfraError: (error) => Effect.succeed({ failed: `${error.phase}: ${error.message}` }),
              DevStepError: (error) =>
                Effect.succeed({
                  failed: `${error.phase} failed: ${
                    error.cause instanceof Error ? error.cause.message : String(error.cause)
                  }`,
                }),
            }),
          );

          if ("plan" in outcome) {
            return {
              status: "planned" as const,
              description: "bos dev unit plan",
              processes: [],
              timings: devTimings,
              plan: outcome.plan,
            };
          }

          if ("failed" in outcome) {
            return {
              status: "error" as const,
              description: outcome.failed,
              processes: [],
              timings: devTimings,
            };
          }

          return {
            status: "started" as const,
            description: outcome.description,
            processes: outcome.processes,
            timings: devTimings,
            session: outcome.session,
            notices: outcome.notices,
          };
        }),

      start: (session, input) =>
        Effect.gen(function* () {
          let activeSession = session;
          if (input.configPath) {
            const override = yield* Effect.promise(() =>
              openResolution({ path: input.configPath }),
            );
            if (!override) {
              return {
                status: "error" as const,
                url: "",
                error: `No config found at ${input.configPath}`,
              };
            }
            activeSession = override;
          }

          const resolvedLevel = resolveDevLogLevel(input.logLevel);
          setPipelineLogLevel(resolvedLevel);
          captureEffectLog();

          const outcome = yield* startBootstrap({ session: activeSession }, input).pipe(
            Effect.provideService(References.MinimumLogLevel, toEffectLogLevel(resolvedLevel)),
            Effect.provide(bootstrapLayers),
            Effect.catchTags({
              StartRemoteConfigMissing: (error) => Effect.succeed({ failed: error.message }),
              StartFetchFailed: (error) => Effect.succeed({ failed: error.message }),
              StartInvalidSource: (error) => Effect.succeed({ failed: error.message }),
              StartBuildFailed: (error) => Effect.succeed({ failed: error.message }),
              StartConfigMissing: () =>
                Effect.succeed({
                  failed:
                    "No configuration found. Provide --account and --gateway flags, or create a local authored config (bos.app.ts).",
                }),
              InfraError: (error) => Effect.succeed({ failed: `${error.phase}: ${error.message}` }),
              DevStepError: (error) =>
                Effect.succeed({
                  failed: `${error.phase} failed: ${
                    error.cause instanceof Error ? error.cause.message : String(error.cause)
                  }`,
                }),
            }),
          );

          if ("failed" in outcome) {
            return {
              status: "error" as const,
              url: "",
              error: outcome.failed,
            };
          }

          return {
            status: "running" as const,
            url: outcome.url,
            session: outcome.session,
            summary: outcome.summary,
          };
        }),
    }),
  );
}
