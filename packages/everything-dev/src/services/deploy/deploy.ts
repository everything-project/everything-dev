import process from "node:process";
import { Context, Effect, Layer, Option } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { DeployResult } from "../../contract";
import type { BosConfig, BosConfigInput, RuntimeConfig } from "../../types";
import { colors } from "../../utils/theme";
import { NodeIoLayer } from "../platform/node-io";
import { openResolution } from "../resolution/session";
import type { PublishError, PublishOk } from "./errors";
import { hasDocker, isValidImageDigest } from "./image";
import { realPostPublishDeps, runPostPublish } from "./post-publish";
import { type PublishInput, PublishService, toPublishBridge } from "./publish/pipeline";
import { type DeployRender, DeployRenderService } from "./render";
import { executionTierSummary, resolveExecutionTier } from "./tier";

interface DeploySession {
  readonly config: BosConfig;
  readonly runtime: RuntimeConfig | null;
  readonly root: string;
  readonly rawConfig: BosConfigInput | null;
}

interface DeployInput {
  readonly registry?: string;
  readonly env: "production" | "staging";
  readonly build: boolean;
  readonly dryRun: boolean;
  readonly verbose: boolean;
  readonly packages: string;
  readonly network?: "mainnet" | "testnet";
  readonly privateKey?: string;
  readonly service?: string;
  readonly imageDigest?: string;
  readonly fullUpload: boolean;
  readonly smoke: boolean;
  readonly requireSmoke: boolean;
  readonly forceRailway: boolean;
}

const asDeployError = (error: unknown): DeployResult => ({
  status: "error",
  registryUrl: "",
  error: error instanceof Error ? error.message : String(error),
});

const deployStage = (
  publish: {
    publish: (input: PublishInput) => Effect.Effect<PublishOk, PublishError>;
  },
  render: DeployRender | undefined,
  session: DeploySession,
  input: DeployInput,
): Effect.Effect<DeployResult, never> =>
  Effect.gen(function* () {
    const imageDigestInput = input.imageDigest ?? process.env.BOS_IMAGE_DIGEST;
    if (imageDigestInput && !isValidImageDigest(imageDigestInput)) {
      return {
        status: "error",
        registryUrl: "",
        error: `Invalid image digest "${imageDigestInput}" — expected sha256:<64 hex characters> (--image-digest / BOS_IMAGE_DIGEST)`,
      };
    }

    const dockerReady = yield* Effect.tryPromise({
      try: hasDocker,
      catch: () => false,
    }).pipe(Effect.catch(() => Effect.succeed(false)));
    if (input.requireSmoke && !dockerReady) {
      return {
        status: "error",
        registryUrl: "",
        error:
          "smoke gate required (--require-smoke) but it cannot run on this host: docker is not available",
      };
    }

    const railwayService = input.service ?? session.config?.ci?.railway?.service;
    const hasDockerfile = yield* Effect.provide(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        return yield* fs.exists(path.join(session.root, "Dockerfile"));
      }),
      NodeIoLayer,
    ).pipe(Effect.catch(() => Effect.succeed(false)));
    const executionTier = resolveExecutionTier({
      railwayService,
      imageEnv: process.env.BOS_IMAGE,
      hasDockerfile,
    });

    render?.phase("Ship", executionTierSummary(executionTier));

    if (input.requireSmoke && executionTier === "hosted") {
      return {
        status: "error",
        registryUrl: "",
        error:
          "smoke gate required (--require-smoke) but the hosted tier has no owned image to boot — drop --smoke/--require-smoke, or set ci.railway.service for a self-deploy train",
      };
    }
    const railwayToken = process.env.RAILWAY_TOKEN || process.env.RAILWAY_API_TOKEN;
    if (executionTier === "self-deploy" && railwayService && !railwayToken) {
      render?.line(
        colors.yellow(
          "  ! ci.railway.service is configured but no RAILWAY_TOKEN / RAILWAY_API_TOKEN is set — " +
            "the Railway redeploy leg will be skipped; the published config goes live at the next redeploy",
        ),
      );
    }
    if (executionTier === "hosted" && railwayToken) {
      render?.line(
        colors.yellow(
          "  RAILWAY_TOKEN / RAILWAY_API_TOKEN is set but the authored config names no Railway service — " +
            "hosted tier: no host legs run in this train",
        ),
      );
    }

    const result = yield* publish
      .publish({
        bosConfig: session.config,
        runtimeConfig: session.runtime,
        configDir: session.root,
        env: input.env,
        build: input.build,
        dryRun: input.dryRun,
        verbose: input.verbose,
        packages: input.packages,
        network: input.network,
        privateKey: input.privateKey,
        registry: input.registry,
        fullUpload: input.fullUpload,
      })
      .pipe(
        Effect.catchTag("PublishError", (error) =>
          Effect.succeed({ ...error.toResult(), status: "error" as const }),
        ),
      );

    if (result.status === "error") {
      return {
        status: "error",
        registryUrl: result.registryUrl,
        txHash: result.txHash,
        kind: result.kind,
        built: result.built,
        skipped: result.skipped,
        error: result.error,
        deployResults: result.deployResults,
      };
    }

    if (result.status === "dry-run") {
      return {
        status: "dry-run",
        registryUrl: result.registryUrl,
        built: result.built,
        skipped: result.skipped,
        tier: executionTier,
      };
    }

    let nextSession: { config: BosConfig | null; runtime: RuntimeConfig | null; root: string } = {
      config: session.config,
      runtime: session.runtime,
      root: session.root,
    };
    if (result.publishConfig) {
      const opened = yield* Effect.tryPromise({
        try: () => openResolution({ cwd: session.root }),
        catch: () => undefined,
      }).pipe(Effect.catch(() => Effect.succeed(undefined)));
      void render;
      if (opened) {
        nextSession = { config: opened.config, runtime: opened.runtime, root: opened.root };
      }
    }

    const configPublished = {
      registryUrl: result.registryUrl,
      txHash: result.txHash,
      ...(result.txUrl ? { txUrl: result.txUrl } : {}),
      pointerDigest: result.pointerDigest,
      remoteDigests: result.remoteDigests,
      built: result.built,
      skipped: result.skipped,
      deployResults: result.deployResults,
    } as const;

    const postPublish = yield* Effect.tryPromise({
      try: () =>
        runPostPublish(
          {
            render,
            sessionRoot: session.root,
            env: input.env,
            smoke: input.smoke,
            requireSmoke: input.requireSmoke,
            imageDigestInput,
            railwayService,
            executionTier,
            hasDockerfile,
            imageEnv: process.env.BOS_IMAGE,
            registry: input.registry,
            network: input.network,
            privateKey: input.privateKey,
            verbose: input.verbose,
            account: nextSession.config?.account,
            domain: nextSession.config?.domain,
            runtimeConfig: nextSession.runtime,
            localConfig: session.rawConfig
              ? (session.rawConfig as unknown as Record<string, unknown>)
              : undefined,
            repository: nextSession.config?.repository,
            release: result.isRelease,
            publishedFrameworkVersion: result.frameworkVersion,
            publishedPointerDigest: result.pointerDigest,
            diff: result.diff,
            forceRailway: input.forceRailway,
          },
          realPostPublishDeps(toPublishBridge(publish)),
        ),
      catch: asDeployError,
    }).pipe(Effect.catch((deployError) => Effect.succeed(asDeployError(deployError))));

    if ("status" in postPublish) return postPublish;

    if (postPublish.failure) {
      return {
        status: "published",
        ...configPublished,
        tier: postPublish.tier,
        image: postPublish.image,
        service: postPublish.service,
        legs: postPublish.legs,
        error: postPublish.failure,
      };
    }

    return {
      status: "deployed",
      ...configPublished,
      tier: postPublish.tier,
      image: postPublish.image,
      service: postPublish.service,
      legs: postPublish.legs,
    };
  });

export class DeployService extends Context.Service<
  DeployService,
  {
    deploy: (session: DeploySession, input: DeployInput) => Effect.Effect<DeployResult, never>;
  }
>()("everything-dev/deploy/deploy") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const publish = yield* PublishService;
      const renderOption = yield* Effect.serviceOption(DeployRenderService);
      const render = Option.getOrUndefined(renderOption);
      return DeployService.of({
        deploy: (session, input) =>
          deployStage(publish, render, session, input).pipe(
            Effect.catchDefect((error) => Effect.succeed(asDeployError(error))),
          ),
      });
    }),
  );
}
