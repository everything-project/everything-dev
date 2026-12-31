import { Effect, Result } from "effect";
import { MISSING_CONFIG_MESSAGE } from "../config";
import { generateCodeArtifacts } from "../services/codegen/artifacts";
import { composeAppManifest, writeAppManifest } from "../services/manifest/app-manifest";
import type { BosEnv } from "../services/resolution/merge";
import { ResolutionSessionService } from "../services/resolution/session";
import {
  BuildService,
  type BuildTargetsInput,
  selectWorkspaceTargets,
} from "../services/workspace/build";
import type { BosBuilder } from "./shared";

export function registerBuild(builder: BosBuilder) {
  return {
    build: builder.build.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const train = yield* BuildService;
      if (!session?.config) {
        return {
          status: "error" as const,
          error: MISSING_CONFIG_MESSAGE,
          built: [],
          skipped: [],
        };
      }
      const bosConfig = session.config;
      const notices: string[] = [];

      const buildEnv: BosEnv = "development";

      const targets = selectWorkspaceTargets(input.packages, bosConfig);
      if (targets.length === 0) {
        const allPackages = [
          ...Object.keys(bosConfig.app ?? {}),
          ...Object.keys(bosConfig.plugins ?? {}),
        ];
        return {
          status: "error" as const,
          error: `Unknown build target(s): ${input.packages} — valid targets: ${allPackages.join(", ") || "none"} (framework packages build via the prerequisite train: pnpm run build <target>)`,
          built: [],
          skipped: [],
        };
      }

      const runtimeConfigResult = yield* Effect.result(
        Effect.tryPromise({
          try: () =>
            session.buildRuntime({
              uiSource: bosConfig.app.ui?.development ? "local" : "remote",
              apiSource: bosConfig.app.api?.development ? "local" : "remote",
              authSource: bosConfig.app.auth?.development ? "local" : "remote",
              hostSource: bosConfig.app.host?.development ? "local" : "remote",
              env: buildEnv,
              plugins: session.runtime?.plugins,
            }),
          catch: (error) =>
            new Error(
              `Could not build the runtime config: ${error instanceof Error ? error.message : String(error)}`,
            ),
        }),
      );
      if (Result.isFailure(runtimeConfigResult)) {
        return {
          status: "error" as const,
          error: runtimeConfigResult.failure.message,
          built: [],
          skipped: [],
        };
      }
      const runtimeConfig = runtimeConfigResult.success;
      for (const message of session.warnings) {
        notices.push(message);
      }

      const artifactsResult = yield* Effect.result(
        Effect.tryPromise({
          try: () =>
            generateCodeArtifacts(session.root, bosConfig, {
              env: buildEnv,
              runtimeConfig,
            }),
          catch: (error) =>
            new Error(
              `Could not generate code artifacts: ${error instanceof Error ? error.message : String(error)}`,
            ),
        }),
      );
      if (Result.isFailure(artifactsResult)) {
        return {
          status: "error" as const,
          error: artifactsResult.failure.message,
          built: [],
          skipped: [],
        };
      }

      const buildInput: BuildTargetsInput = {
        configDir: session.root,
        bosConfig,
        runtimeConfig,
        targets,
        deploy: false,
        dryRun: input.dryRun,
      };
      const targetsResult = yield* Effect.result(
        Effect.tryPromise({
          try: () => train.buildTargets(buildInput),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        }),
      );
      if (Result.isFailure(targetsResult)) {
        return {
          status: "error" as const,
          error: targetsResult.failure.message,
          built: [],
          skipped: [],
        };
      }
      const { built, skipped } = targetsResult.success;

      if (input.dryRun) {
        return { status: "success" as const, built: [], skipped, notices };
      }

      // bos.manifest.json (plan 125): every verification reads this file —
      // written here, where the resolved composition and the build outputs
      // are both in hand. Best-effort: a manifest failure is a notice.
      try {
        writeAppManifest(
          session.root,
          composeAppManifest({
            configDir: session.root,
            config: bosConfig as unknown as Parameters<typeof composeAppManifest>[0]["config"],
            leafConfig: session.rawConfig as { domain?: string } | null,
            built,
          }),
        );
      } catch (error) {
        notices.push(
          `bos.manifest.json not written: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      if (built.length === 0) {
        return {
          status: "error" as const,
          error: `Nothing to build — no local targets matched${skipped.length > 0 ? `: ${skipped.join(", ")}` : ""}`,
          built: [],
          skipped,
          notices,
        };
      }

      return {
        status: "success" as const,
        built,
        skipped,
        notices,
      };
    }),
  };
}
