import path from "node:path";
import { Data, Effect } from "effect";
import {
  buildRuntimeConfig,
  buildRuntimePluginsForConfig,
  findConfigPath,
  getHostDevelopmentPort,
} from "../../config";
import type { StartOptions } from "../../contract";
import { isRailwayPublicProxyUrl } from "../../db/driver";
import {
  deleteProcessEnv,
  getProcessEnv,
  operatorEnvRecord,
  processEnvRecord,
  setProcessEnv,
} from "../../env/process-env";
import { captureShellEnv, ProjectEnv } from "../../env/project-env";
import { planInfra } from "../../infra/planner";
import type { InfraPlan } from "../../infra/types";
import type { BosConfig } from "../../types";
import { domainOf } from "../../types";
import { generateCodeArtifacts } from "../codegen/artifacts";
import { type BootstrapDeps, DevStepError, loadEnvStep } from "../dev/boot";
import { emitProgress } from "../dev/progress";
import { type AppOrchestrator, buildServiceDescriptorMap } from "../dev/service-descriptor";
import type { DevSessionData, StartSummary } from "../dev/session";
import { applyCompositionLockfile, type LockfileDrift } from "../lockfile/boot";
import { readLockfileIfExists } from "../lockfile/schema";
import { latestUrlFor } from "../registry/client";
import { compositionRefOf } from "../registry/keys";
import { resolvePublishedConfig } from "../registry/published";
import { bootSnapshotOf, readBootSnapshot, writeBootSnapshot } from "../snapshot/schema";
import { buildWorkspaceTargets, selectWorkspaceTargets } from "../workspace/build";
import {
  collectLocalByteSlots,
  digestSlotDist,
  type LocalByteMaterialization,
  type LocalSlotDigest,
  rewriteConfigForLocalBytes,
  startLocalBytePlane,
} from "./local-bytes";
import { bootSnapshotEnv, createRegistryConfigSource } from "./snapshot-source";
import {
  isRegistryStart,
  publishedSourceConflict,
  resolveStartConfigSource,
  type StartConfigSource,
} from "./source";

export class StartFetchFailed extends Data.TaggedError("StartFetchFailed")<{ message: string }> {}

export class StartRemoteConfigMissing extends Data.TaggedError("StartRemoteConfigMissing")<{
  message: string;
}> {}

export class StartConfigMissing extends Data.TaggedError("StartConfigMissing")<
  Record<string, never>
> {}

export class StartInvalidSource extends Data.TaggedError("StartInvalidSource")<{
  message: string;
}> {}

export class StartBuildFailed extends Data.TaggedError("StartBuildFailed")<{
  phase: string;
  cause?: unknown;
}> {
  override get message() {
    const detail =
      this.cause instanceof Error ? this.cause.message : String(this.cause ?? "unknown cause");
    return `${this.phase} failed: ${detail}`;
  }
}

/** The degraded-boot rung's seams (ADR 0041): the live registry fetch, the
 * persisted snapshot load, and the persist-on-resolution writer — one source
 * for both the healthy and the degraded path. */
const registryConfigSource = createRegistryConfigSource({
  fetchPublishedConfig: (account, gateway, registryOverride) =>
    resolvePublishedConfig(account, gateway, registryOverride),
  loadSnapshot: (account, gateway, dir) =>
    readBootSnapshot(account, gateway, dir ? { dir } : undefined),
  persistSnapshot: async (account, gateway, resolved) => {
    await writeBootSnapshot(bootSnapshotOf({ account, gateway, config: resolved }));
  },
});

/**
 * A production start booting from an explicit config has declared that config
 * as its truth — the host's SnapshotWatch must not override it with the
 * registry pointer mid-run (a fixture-booted stack carrying a live identity
 * would otherwise adopt a foreign generation 30 seconds in, and a
 * config-path production boot is the operator's declared truth). The watch
 * stays on for identity-driven boots — adopting published config changes is
 * its feature. An operator-set interval always wins.
 */
export function setSnapshotWatchIntervalForBoot(
  source: StartConfigSource,
  env: "production" | "staging",
  processEnv: { BOS_SNAPSHOT_WATCH_INTERVAL_MS?: string } = process.env as {
    BOS_SNAPSHOT_WATCH_INTERVAL_MS?: string;
  },
): void {
  if (processEnv.BOS_SNAPSHOT_WATCH_INTERVAL_MS !== undefined) return;
  if (env !== "production" || !source.configPath) return;
  processEnv.BOS_SNAPSHOT_WATCH_INTERVAL_MS = "0";
}

export const startBootstrap = (deps: BootstrapDeps, input: StartOptions) =>
  Effect.gen(function* () {
    const shell = yield* captureShellEnv;
    const projectEnv = yield* ProjectEnv;

    const sessionRoot = deps.session?.root ?? process.cwd();

    yield* loadEnvStep(projectEnv, sessionRoot);

    yield* emitProgress({ phase: "config", status: "running" });

    const bosEnv = input.env ?? (getProcessEnv("BOS_ENV") === "staging" ? "staging" : "production");
    const explicitConfig = resolveStartConfigSource(input, {
      BOS_ACCOUNT: getProcessEnv("BOS_ACCOUNT"),
      BOS_GATEWAY: getProcessEnv("BOS_GATEWAY"),
    });
    const registry = input.registry ?? getProcessEnv("BOS_REGISTRY");
    const publishedConflict = publishedSourceConflict(input.published, explicitConfig);
    if (publishedConflict) {
      return yield* new StartInvalidSource({ message: publishedConflict });
    }
    setSnapshotWatchIntervalForBoot(explicitConfig, bosEnv);

    const warnings: string[] = [];

    let config: BosConfig | null = null;
    let configResolutionSource: "registry" | "snapshot" | undefined;

    if (explicitConfig.configPath) {
      config = deps.session?.config ?? null;
    } else if (explicitConfig.registry) {
      const { account, domain } = explicitConfig.registry;
      const expectedUrl = latestUrlFor(
        { kind: "runtimeConfig", ref: compositionRefOf({ accountId: account, gatewayId: domain }) },
        registry !== undefined ? { registry } : undefined,
      );
      const resolved = yield* Effect.tryPromise({
        try: () =>
          registryConfigSource.resolve({
            account,
            gateway: domain,
            registry: registry !== undefined ? registry : undefined,
            allowSnapshot: getProcessEnv("BOS_SNAPSHOT_BOOT") !== "never",
          }),
        catch: (error) =>
          new StartFetchFailed({
            message: `Failed to fetch config for bos://${account}/${domain}: ${
              error instanceof Error ? error.message : "Unknown error"
            }\nExpected URL: ${expectedUrl}`,
          }),
      });
      if (resolved === null) {
        return yield* new StartRemoteConfigMissing({
          message: `No config found at bos://${account}/${domain}. Verify the account and gateway are correct and the config has been published.\nExpected URL: ${expectedUrl}`,
        });
      }
      config = resolved.config;
      configResolutionSource = resolved.source;
      for (const warning of resolved.warnings) {
        warnings.push(warning);
      }
    } else {
      config = deps.session?.config ?? null;
    }

    if (!config) {
      return yield* new StartConfigMissing({});
    }

    if (!explicitConfig.configPath) {
      if (explicitConfig.registry?.account) {
        config = { ...config, account: explicitConfig.registry.account };
      }
      if (explicitConfig.registry?.domain) {
        config = { ...config, domain: domainOf(explicitConfig.registry.domain) };
      }
    }

    // The lockfile is the boot's authority for remote coordinates (ADR 0042):
    // frozen descriptors stamp the resolved composition; enforcement is CI's job.
    const lockfile = yield* Effect.tryPromise(() => readLockfileIfExists(sessionRoot)).pipe(
      Effect.catch(() => Effect.succeed(null)),
    );
    if (lockfile) {
      const application = applyCompositionLockfile(config, lockfile);
      config = application.config;
      for (const entry of application.applied) {
        warnings.push(`composition lockfile stamped ${entry} — the resolved remote had no pin`);
      }
      for (const entry of application.drift as LockfileDrift[]) {
        warnings.push(
          `composition lockfile drift at ${entry.path}: ${entry.detail} — the frozen composition wins; run \`bos lock\` to refresh`,
        );
      }
    }
    const baseConfig: BosConfig = config;

    // The local-bytes mode (#1282, ADR 0071): local config → deploy-shaped
    // build train → local dists digested and served over loopback as production pins.
    let workingConfig = baseConfig;
    if (!isRegistryStart(explicitConfig)) {
      const localSlots = collectLocalByteSlots(baseConfig, sessionRoot);
      if (localSlots.length > 0) {
        yield* emitProgress({ phase: "build", status: "running" });
        const session = deps.session;
        const artifactRuntime = session
          ? yield* Effect.tryPromise({
              try: () =>
                session.buildRuntime({
                  uiSource: baseConfig.app.ui?.development ? "local" : "remote",
                  apiSource: baseConfig.app.api?.development ? "local" : "remote",
                  authSource: baseConfig.app.auth?.development ? "local" : "remote",
                  hostSource: baseConfig.app.host?.development ? "local" : "remote",
                  env: "development",
                }),
              catch: (cause) =>
                new StartBuildFailed({ phase: "resolve build-time runtime config", cause }),
            })
          : null;
        yield* Effect.tryPromise({
          try: () =>
            generateCodeArtifacts(sessionRoot, baseConfig, {
              env: "development",
              ...(artifactRuntime ? { runtimeConfig: artifactRuntime } : {}),
            }),
          catch: (cause) => new StartBuildFailed({ phase: "generate build inputs", cause }),
        });

        const publishResult = yield* Effect.tryPromise({
          try: () =>
            buildWorkspaceTargets(
              {
                configDir: sessionRoot,
                bosConfig: baseConfig,
                runtimeConfig: artifactRuntime ?? null,
                targets: selectWorkspaceTargets("local", baseConfig),
                deploy: true,
                verbose: input.verbose,
              },
              {
                render: {
                  prerequisites: (names: readonly string[]) => {
                    if (names.length > 0) {
                      console.log(`[start] rebuilt prerequisites: ${names.join(", ")}`);
                    }
                  },
                  outcome: (outcome) => {
                    if (!outcome.success) return;
                    console.log(
                      `[start] built ${outcome.key} in ${(outcome.durationMs / 1000).toFixed(1)}s`,
                    );
                  },
                },
              },
            ),
          catch: (cause) => new StartBuildFailed({ phase: "build local workspaces", cause }),
        });
        const failures = (publishResult.deployResults ?? []).filter((entry) => !entry.success);
        if (failures.length > 0) {
          return yield* new StartBuildFailed({
            phase: "build local workspaces",
            cause: new Error(
              failures.map((entry) => `${entry.key}: ${entry.error ?? "build failed"}`).join("\n"),
            ),
          });
        }
        yield* emitProgress({ phase: "build", status: "done" });

        const digests: LocalSlotDigest[] = [];
        for (const slot of localSlots) {
          const backend = yield* Effect.tryPromise({
            try: () =>
              digestSlotDist(
                path.join(slot.workspace, "dist"),
                slot.ui === "workspace" ? path.join(slot.workspace, "dist", "ssr") : undefined,
              ),
            catch: (cause) => new StartBuildFailed({ phase: "digest local workspaces", cause }),
          });
          digests.push({ key: slot.key, surface: "backend", ...backend });
          if (slot.ui === "folder") {
            const ui = yield* Effect.tryPromise({
              try: () =>
                digestSlotDist(
                  path.join(slot.workspace, "ui", "dist"),
                  path.join(slot.workspace, "ui", "dist", "ssr"),
                ),
              catch: (cause) => new StartBuildFailed({ phase: "digest local workspaces", cause }),
            });
            digests.push({ key: slot.key, surface: "ui", ...ui });
          }
        }
        const plane: LocalByteMaterialization = yield* Effect.tryPromise({
          try: () => startLocalBytePlane(localSlots, digests),
          catch: (cause) => new StartBuildFailed({ phase: "start the local byte plane", cause }),
        });
        workingConfig = rewriteConfigForLocalBytes(baseConfig, plane, {
          ssr: input.noSsr !== true,
        });
        warnings.push(
          `local bytes: serving ${localSlots.map((slot) => slot.key).join(", ")} from built dists ` +
            `over loopback (${publishResult.built.length} workspace(s) built through the publish pipeline)` +
            (input.noSsr === true ? " — SSR disabled (--no-ssr)" : ""),
        );
      }
    }

    if (!getProcessEnv("BOS_ACCOUNT") && baseConfig.account) {
      setProcessEnv("BOS_ACCOUNT", baseConfig.account);
    }
    if (!getProcessEnv("BOS_GATEWAY") && baseConfig.domain) {
      setProcessEnv("BOS_GATEWAY", baseConfig.domain);
    }

    const port = input.port ?? getHostDevelopmentPort(baseConfig.app.host.development);
    const isStaging = bosEnv === "staging";
    const runtimePlugins = yield* Effect.tryPromise({
      try: () => buildRuntimePluginsForConfig(workingConfig, sessionRoot, "production"),
      catch: (cause) => new DevStepError({ phase: "resolve runtime plugins", cause }),
    });
    const runtimeConfig = yield* Effect.tryPromise({
      try: () =>
        buildRuntimeConfig(workingConfig, sessionRoot, "production", {
          uiSource: "remote",
          apiSource: "remote",
          authSource: "remote",
          hostSource: "remote",
          plugins: runtimePlugins,
        }),
      catch: (cause) => new DevStepError({ phase: "build runtime config", cause }),
    });

    if (isStaging && baseConfig.staging?.domain) {
      runtimeConfig.domain = baseConfig.staging.domain;
    }

    if (isStaging) {
      runtimeConfig.env = "staging";
    }

    yield* emitProgress({ phase: "generate artifacts", status: "running" });
    yield* Effect.tryPromise({
      try: () =>
        generateCodeArtifacts(sessionRoot, workingConfig, {
          env: "production",
          runtimeConfig,
        }),
      catch: (cause) => new DevStepError({ phase: "generate artifacts", cause }),
    });
    yield* emitProgress({ phase: "generate artifacts", status: "done" });

    const productionEnv: Record<string, string> = {};

    const localhostOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
    const corsOrigin = getProcessEnv("CORS_ORIGIN");
    const isLocalhostProductionOrigin =
      corsOrigin !== undefined && localhostOrigin.test(corsOrigin);
    if (isLocalhostProductionOrigin && isRegistryStart(explicitConfig)) {
      warnings.push(
        `CORS_ORIGIN is a localhost origin (${corsOrigin}) in a registry production start — overriding with the configured domain`,
      );
      deleteProcessEnv("CORS_ORIGIN");
      deleteProcessEnv("BASE_URL");
    }

    if (!getProcessEnv("CORS_ORIGIN") && baseConfig.domain) {
      const effectiveDomain = isStaging
        ? (baseConfig.staging?.domain ?? baseConfig.domain)
        : baseConfig.domain;
      const defaultOrigin = `https://${effectiveDomain}`;
      productionEnv.CORS_ORIGIN = defaultOrigin;
      productionEnv.BASE_URL = defaultOrigin;
      warnings.push(`CORS_ORIGIN defaulting to ${defaultOrigin}`);
    }

    const requiredSecrets = new Set<string>();
    const missingSecrets: string[] = [];

    if (runtimeConfig.host.secrets) {
      for (const s of runtimeConfig.host.secrets) requiredSecrets.add(s);
    }
    if (runtimeConfig.auth?.secrets) {
      for (const s of runtimeConfig.auth.secrets) requiredSecrets.add(s);
    }
    if (runtimeConfig.api?.secrets) {
      for (const s of runtimeConfig.api.secrets) requiredSecrets.add(s);
    }
    for (const plugin of Object.values(runtimeConfig.plugins ?? {})) {
      if (plugin.secrets) {
        for (const s of plugin.secrets) {
          if (s.endsWith("_DATABASE_URL")) continue;
          requiredSecrets.add(s);
        }
      }
    }

    for (const secret of requiredSecrets) {
      const value = getProcessEnv(secret);
      if (!value || value.length === 0) {
        missingSecrets.push(secret);
      }
    }

    if (missingSecrets.length > 0) {
      warnings.push(`Missing ${missingSecrets.length} secret(s): ${missingSecrets.join(", ")}`);
    }

    for (const [secret, value] of Object.entries(processEnvRecord())) {
      if (!value || !secret.endsWith("_DATABASE_URL")) continue;
      if (isRailwayPublicProxyUrl(value)) {
        const host = new URL(value).hostname;
        warnings.push(
          `${secret} points at Railway's public proxy (${host}) — its TLS certificate is self-signed, ` +
            `so connections use unverified TLS. Prefer the private *.railway.internal URL when the ` +
            `database runs in the same Railway project.`,
        );
      }
    }

    if (!operatorEnvRecord().API_DATABASE_URL && !operatorEnvRecord().AUTH_DATABASE_URL) {
      warnings.push(
        "No *_DATABASE_URL set — workspaces boot on per-identity local PGlite defaults " +
          "(.bos/db/<slug>, one data dir per workspace). Set API_DATABASE_URL/AUTH_DATABASE_URL " +
          "in .env to a postgres:// URL for production durability.",
      );
    }

    const stagingEnvVars: Record<string, string> = isStaging
      ? { BOS_GATEWAY: baseConfig.staging?.domain ?? baseConfig.domain ?? "" }
      : {};

    const plan: InfraPlan = yield* planInfra({
      configDir: sessionRoot,
      bosConfig: runtimeConfig,
      operatorEnv: operatorEnvRecord(),
      cli: {
        port: input.port,
        ssr: false,
        proxy: false,
        hostSource: "remote",
        uiSource: "remote",
        apiSource: "remote",
        authSource: "remote",
      },
    });

    const services = buildServiceDescriptorMap(plan.runtimeConfig);

    const configSource = explicitConfig.configPath
      ? explicitConfig.configPath
      : explicitConfig.registry
        ? `bos://${explicitConfig.registry.account}/${explicitConfig.registry.domain}`
        : (findConfigPath() ?? "bos.config.json");

    const configSourceHttp = explicitConfig.registry
      ? latestUrlFor(
          {
            kind: "runtimeConfig",
            ref: compositionRefOf({
              accountId: explicitConfig.registry.account,
              gatewayId: explicitConfig.registry.domain,
            }),
          },
          registry !== undefined ? { registry } : undefined,
        )
      : undefined;

    const summary: StartSummary = {
      configSource,
      configSourceHttp,
      bytesSource: isRegistryStart(explicitConfig) ? "published" : "local",
      account: baseConfig.account,
      domain: baseConfig.domain ?? undefined,
      modules: {
        host: plan.runtimeConfig.host.remoteUrl ?? plan.runtimeConfig.host.url ?? "local",
        ui: plan.runtimeConfig.ui.url ?? "local",
        api: plan.runtimeConfig.api.url ?? "local",
        auth: plan.runtimeConfig.auth?.url ?? undefined,
      },
      warnings,
    };

    const orchestrator: AppOrchestrator = {
      packages: ["host"],
      env: {
        NODE_ENV: "production",
        ...bootSnapshotEnv(configResolutionSource),
        ...productionEnv,
        ...stagingEnvVars,
        ...plan.launch.env,
      },
      description: `${isStaging ? "Staging" : "Production"} Mode (${baseConfig.account})`,
      port: plan.resolvedPorts.host ?? port,
      // Log persistence stays off for start stacks: the SSR host emits ~80
      // log events per page render (i18n uncompiled-catalog warnings), and
      // the file sink writes every event twice through a serialized
      // appendFile chain regardless of level or dedup — on a loaded machine
      // that chain starves the event loop and degrades SSR/hydration
      // mid-suite. Boot failures are diagnosed from stdout (the renderer
      // prints error-level lines; the smoke captures 400 lines of it).
    };

    yield* emitProgress({ phase: "config", status: "done" });

    return {
      session: {
        orchestrator,
        services,
        runtimeConfig: plan.runtimeConfig,
        envGenerated: plan.envGenerated,
        shellEnv: shell,
      } satisfies DevSessionData,
      summary,
      url: plan.launch.hostUrl ?? `http://localhost:${plan.resolvedPorts.host ?? port}`,
    };
  });
