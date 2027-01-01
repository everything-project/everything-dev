import { dirname } from "node:path";
import process from "node:process";
import * as p from "@clack/prompts";
import { Context, Effect, Layer } from "effect";
import { buildScoped, buildScopedContext, createPlugin } from "every-plugin";
import { z } from "zod";
import { cliDeployRender } from "./cli/render/publish";
import { cliWorkspaceBuildRender } from "./cli/render/workspace-build";
import { bosContract } from "./contract";
import { DatabaseBindings, makeDatabaseBindings } from "./db/bindings";
import { DrizzleKit, makeDrizzleKitLive } from "./db/drizzle-kit";
import { ProjectEnv, ProjectEnvLive } from "./env/project-env";
import { registerBuild } from "./handlers/build";
import { registerCapability } from "./handlers/capability";
import { registerCheck } from "./handlers/check";
import { registerClean } from "./handlers/clean";
import { registerCompose } from "./handlers/compose";
import { registerConfig } from "./handlers/config";
import { registerDb } from "./handlers/db";
import { registerDeploy } from "./handlers/deploy";
import { registerDev } from "./handlers/dev";
import { registerDoctor } from "./handlers/doctor";
import { registerImport } from "./handlers/import";
import { registerInfo } from "./handlers/info";
import { registerInit } from "./handlers/init";
import { registerInstall } from "./handlers/install";
import { registerKeys } from "./handlers/keys";
import { registerLock } from "./handlers/lock";
import { registerOps } from "./handlers/ops";
import { registerPlugins } from "./handlers/plugins";
import { registerProcesses } from "./handlers/processes";
import { registerSecrets } from "./handlers/secrets";
import { registerSeed } from "./handlers/seed";
import { registerSmoke } from "./handlers/smoke";
import { registerSource } from "./handlers/source";
import { registerStage } from "./handlers/stage";
import { registerTypesPublish } from "./handlers/types-publish";
import { registerUpgrade } from "./handlers/upgrade";
import { DeviceLoginService } from "./services/auth/device-login";
import { SessionStore } from "./services/auth/session-store";
import { SignerService } from "./services/auth/signer";
import { SiteClient } from "./services/auth/site-client";
import { DbOpsService } from "./services/db/ops";
import { DeployService } from "./services/deploy/deploy";
import { BundleStorage, PreflightService, RegistryStore } from "./services/deploy/deps";
import { PublishService } from "./services/deploy/publish/pipeline";
import { DeployRenderService } from "./services/deploy/render";
import { DevFlowService } from "./services/dev/flow";
import { OpsService } from "./services/ops";
import { ManifestService } from "./services/platform/manifest";
import { PluginAdminService } from "./services/plugins-admin";
import { ProcessesService } from "./services/processes/service";
import { RegistryClient } from "./services/registry/client";
import { openResolution, ResolutionSessionService } from "./services/resolution/session";
import { InitFlowService } from "./services/scaffold/init-flow";
import { BuildService, WorkspaceBuildRenderService } from "./services/workspace/build";
import { regenerationRemedy } from "./utils/checkout-bootstrap";
import { formatUnknownError } from "./utils/errors";

export { resolveRemoteConfigChain } from "./handlers/config";
export { type ProgressEvent, pluginEvents } from "./services/dev/progress";
export type { DevSessionData, StartSummary } from "./services/dev/session";

const buildRenderLayer = Layer.succeed(
  WorkspaceBuildRenderService,
  WorkspaceBuildRenderService.of(cliWorkspaceBuildRender),
);

const deployRenderLayer = Layer.succeed(
  DeployRenderService,
  DeployRenderService.of(cliDeployRender),
);

const buildServiceLayer = BuildService.Live.pipe(Layer.provide(buildRenderLayer));

export default createPlugin({
  variables: z.object({
    configPath: z.string().optional(),
    // The artifact root (cwd-derived) — decoupled from configPath so an
    // explicit boot config (--config-path fixture) validates and loads
    // without redirecting where the CLI writes generated artifacts.
    configDir: z.string().optional(),
  }),
  secrets: z.object({}),
  contract: bosContract,
  initialize: (config, _plugins) =>
    Effect.gen(function* () {
      const configPath = config.variables.configPath;
      const session = yield* Effect.tryPromise({
        try: async () => {
          const envAccount = process.env.BOS_ACCOUNT;
          const envGateway = process.env.BOS_GATEWAY;
          // Image mode (no authored config): resolve the published pointer, softly.
          if (!configPath && envAccount && envGateway) {
            try {
              return await openResolution({ account: envAccount, gateway: envGateway });
            } catch (error) {
              console.error(
                `[CLI] published-config resolution failed — continuing without a session: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
              return null;
            }
          }
          return openResolution({ path: configPath });
        },
        catch: (error) => {
          const remedy = regenerationRemedy(dirname(configPath ?? process.cwd()), error);
          if (remedy === null) {
            return error instanceof Error ? error : new Error(formatUnknownError(error));
          }
          return new Error(remedy);
        },
      });

      const projectEnv = yield* buildScoped(ProjectEnv, ProjectEnvLive);
      const effectContext = yield* Effect.context();

      const configDir = config.variables.configDir ?? session?.root ?? process.cwd();

      const services = yield* buildScopedContext(
        Layer.mergeAll(
          makeDatabaseBindings({
            projectDir: configDir,
            loadRuntimeConfig: async () => (await session?.buildRuntime()) ?? null,
            loadEnv: () => Effect.runPromiseWith(effectContext)(projectEnv.load(configDir)),
          }),
          makeDrizzleKitLive({
            projectDir: configDir,
            onLog: (message) => p.log.info(message),
          }),
        ),
      );

      const dbBindingsLayer = Layer.succeed(
        DatabaseBindings,
        Context.get(services, DatabaseBindings),
      );
      const drizzleKitLayer = Layer.succeed(DrizzleKit, Context.get(services, DrizzleKit));
      const publishLayer = PublishService.Live.pipe(
        Layer.provide(
          Layer.mergeAll(
            BundleStorage.Live,
            RegistryStore.Live,
            SignerService.Live,
            PreflightService.Live,
            buildServiceLayer,
          ),
        ),
      );

      const deployStageLayer = DeployService.Live.pipe(Layer.provide(publishLayer));
      return Layer.mergeAll(
        Layer.succeed(ResolutionSessionService, session),
        dbBindingsLayer,
        drizzleKitLayer,
        ProcessesService.Live,
        SiteClient.Live,
        SessionStore.Live,
        DeviceLoginService.Live.pipe(Layer.provide(SiteClient.Live)),
        buildRenderLayer,
        buildServiceLayer,
        publishLayer,
        deployStageLayer,
        deployRenderLayer,
        OpsService.Live,
        DbOpsService.Live.pipe(Layer.provide(Layer.mergeAll(dbBindingsLayer, drizzleKitLayer))),
        PluginAdminService.Live.pipe(Layer.provide(publishLayer)),
        DevFlowService.Live,
        InitFlowService.Live,
        ManifestService.Live,
        SignerService.Live,
        PreflightService.Live,
        RegistryClient.Live,
      );
    }),
  createRouter: (builder) => ({
    ...registerConfig(builder),
    ...registerPlugins(builder),
    ...registerCapability(builder),

    ...registerDev(builder),
    ...registerBuild(builder),
    ...registerDeploy(builder),
    ...registerLock(builder),
    ...registerClean(builder),
    ...registerSmoke(builder),
    ...registerKeys(builder),
    ...registerSecrets(builder),
    ...registerSource(builder),
    ...registerProcesses(builder),
    ...registerInit(builder),
    ...registerInstall(builder),
    ...registerImport(builder),
    ...registerCheck(builder),
    ...registerUpgrade(builder),
    ...registerCompose(builder),
    ...registerDoctor(builder),
    ...registerInfo(builder),
    ...registerTypesPublish(builder),
    ...registerSeed(builder),
    ...registerStage(builder),
    ...registerDb(builder),
    ...registerOps(builder),
  }),
});
