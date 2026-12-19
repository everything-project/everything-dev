import { readFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { serve } from "@hono/node-server";
import {
  Cause,
  Clock,
  Config,
  ConfigProvider,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberHandle,
  Layer,
  ManagedRuntime,
  Option,
  References,
} from "effect";
import { OtlpExporter } from "effect/observability";
import { watchParentPipe } from "every-plugin/dev/watch";
import { Logging } from "every-plugin/logging";
import { IntegritySpine } from "every-plugin/remote-runtime";
import { convergenceVerdict } from "everything-dev/convergence";
import { suppressPgQueryQueueDeprecation } from "everything-dev/db";
import { pointerDigest, remoteDigests } from "everything-dev/digest";
import { type Context, Hono } from "hono";
import type { AuthVariables } from "./lib/auth";
import { getCspStrict, SecurityMiddleware } from "./middleware/security";
import { createStaticAssetProxyHandler } from "./middleware/static-proxy";
import { setupApiRoutes } from "./routes/api";
import { createCompositionEventsRoute } from "./routes/composition-events";
import { createDevErrorsRoute } from "./routes/dev-errors";
import { mountTlsAskRoute } from "./routes/edge";
import { getSnapshotBootHealth, type HealthLoadingState } from "./routes/health";
import { createSsrFallbackHandler } from "./routes/ssr";
import { createSessionMiddleware, registerAuthHandler } from "./services/auth";
import { clientEventTally } from "./services/client-events";
import { ConfigService, type RuntimeConfig } from "./services/config";
import { forkDevPluginAdopt } from "./services/dev-plugin-adopt";
import { HostServerError } from "./services/errors";
import { FederationContainers } from "./services/federation/containers";
import { FederationLifecycle } from "./services/federation/lifecycle";
import { FederationLoader } from "./services/federation/loader";
import { makeSsrSpine } from "./services/federation/shared";
import { InstanceReplacement } from "./services/instance-replacement";
import { buildAgentCard, buildMcpDescriptor, closeMcpServer } from "./services/mcp";
import { PluginsService } from "./services/plugins";
import { deploymentDigest, RuntimeSnapshot } from "./services/runtime-snapshot";
import { SnapshotCoordinator } from "./services/snapshot-coordinator";
import { SnapshotReconciler } from "./services/snapshot-reconciler";
import {
  type AdoptLedger,
  emptyAdoptLedger,
  SnapshotWatch,
  watchIntervalMs,
} from "./services/snapshot-watch";
import { telemetryConfig, telemetryLayer } from "./services/telemetry";
import { composeUi, isSsrAvailable, type UiComposeCacheState } from "./services/ui-compose";
import { minimumLogLevel } from "./utils/effect-run";
import { extractErrorDetails } from "./utils/errors";
import { logger } from "./utils/logger";

type HonoEnv = { Variables: AuthVariables };

suppressPgQueryQueueDeprecation();

interface CompositionHealth {
  status: "disabled" | "composing" | "ready" | "failed";
  digest?: string;
  error?: string;
  /** Outcome of the post-listen self-probe — pending until it completes. */
  selfProbe?: { status: "pending" | "passed" | "failed"; error?: string };
}

/**
 * One serving state for boot and requests: requests capture ONE snapshot
 * state (config + both serving caches) and a swap flips readers atomically
 * (C7); boot composition warms the snapshot's own compose cache, so the boot
 * work is never re-done. Boot composition is awaited before /health
 * registers, so "composing" never reaches a response — and if it somehow
 * could, the honest answer is degraded, not ready.
 */
/**
 * The serving build's identity (#537) — the subset of the platform release
 * manifest a consumer needs to answer "which build is this stack composing
 * against?" with one request. Injected at boot by the process that loads
 * this module (the host bundle itself is a federation remote whose
 * `import.meta.url` is a CDN URL, so it cannot read the in-image file).
 */
export interface PlatformBuildInfo {
  frameworkVersion: string;
  everyPluginVersion?: string;
  gitSha?: string;
  image?: { ref: string; tags: string[] };
}

export const createStartServer = (onReady?: () => void, platform?: PlatformBuildInfo | null) =>
  Effect.gen(function* () {
    const port = yield* Config.Number("PORT").pipe(Config.withDefault(3000));
    const nodeEnv = yield* Config.String("NODE_ENV").pipe(Config.withDefault("development"));
    const isDev = nodeEnv !== "production";
    const CSP_STRICT = getCspStrict(isDev);

    const config = yield* ConfigService;
    const boot = { id: crypto.randomUUID(), startedAt: Date.now() };
    const plugins = yield* PluginsService;
    const security = yield* SecurityMiddleware;
    yield* FederationLifecycle;
    const federationLoader = yield* FederationLoader;
    const federationContainers = yield* FederationContainers;
    const apiProxyMode = Boolean(config.api?.proxy);

    const ssrEnabled = isSsrAvailable(config);
    const compositionHealth: CompositionHealth = ssrEnabled
      ? { status: "composing" }
      : { status: "disabled" };

    const snapshot = yield* RuntimeSnapshot;
    const effectContext = yield* Effect.context();
    const getBaseConfig = async () =>
      (await Effect.runPromiseWith(effectContext)(snapshot.get)).config;
    const getServingState = () => Effect.runPromiseWith(effectContext)(snapshot.get);
    const getPendingRestart = async (): Promise<readonly string[]> =>
      Effect.runPromiseWith(effectContext)(
        Effect.gen(function* () {
          const coordinator = yield* Effect.serviceOption(SnapshotCoordinator);
          return Option.isSome(coordinator) ? yield* coordinator.value.pendingRestart : [];
        }),
      );
    const getWatchLedger = async (): Promise<AdoptLedger> =>
      Effect.runPromiseWith(effectContext)(
        Effect.gen(function* () {
          const watch = yield* Effect.serviceOption(SnapshotWatch);
          return Option.isSome(watch) ? watch.value.adoptLedger : { ...emptyAdoptLedger };
        }),
      );
    const bootedFromSnapshot = process.env.BOS_BOOT_SNAPSHOT === "1";
    const app = new Hono<HonoEnv>();

    app.onError((err: unknown, c: Context<HonoEnv>) => {
      const details = extractErrorDetails(err);
      logger.error(`[Hono Error] ${c.req.method} ${c.req.path}`);
      logger.error(`[Hono Error] Message: ${details.message}`);
      if (details.cause) {
        logger.error(`[Hono Error] Cause: ${details.cause}`);
      }
      if (details.stack) {
        logger.error(`[Hono Error] Stack:\n${details.stack}`);
      }
      return c.json({ error: details.message, cause: details.cause }, 500);
    });

    app.use("/*", security.cors);
    app.use("/*", security.csrf);
    app.use("/*", security.rateLimit);
    app.use("/*", security.rateLimitMutation);
    app.use("/*", security.rateLimitAgent);
    app.use("*", security.csp);

    // Host paths (plan 069 phase 2, dev only): when BOS_DEV_HOST_PATHS=1,
    // local backend slots don't run processes — the host serves each slot's
    // dist at /__dev/slots/{key}/* and the MF remote URLs point here. Dev
    // sessions only; production never mounts it.
    if (isDev && process.env.BOS_DEV_HOST_PATHS === "1") {
      const slotHandlers = new Map<string, (relPath: string) => Promise<Response>>();
      const contentTypeFor = (filePath: string): string => {
        const dot = filePath.lastIndexOf(".");
        const ext = dot === -1 ? "" : filePath.slice(dot);
        return (
          {
            ".js": "text/javascript",
            ".mjs": "text/javascript",
            ".map": "application/json",
            ".json": "application/json",
            ".css": "text/css",
            ".html": "text/html",
            ".wasm": "application/wasm",
          }[ext] ?? "application/octet-stream"
        );
      };
      const localSlots: Array<[string, string]> = [];
      const apiSlot = config.api;
      if (apiSlot?.source === "local" && apiSlot.localPath) {
        localSlots.push(["api", apiSlot.localPath]);
      }
      const authSlot = config.auth;
      if (authSlot?.source === "local" && authSlot.localPath) {
        localSlots.push(["auth", authSlot.localPath]);
      }
      for (const [key, plugin] of Object.entries(config.plugins ?? {})) {
        if (plugin.source === "local" && plugin.localPath) localSlots.push([key, plugin.localPath]);
      }
      for (const [key, localPath] of localSlots) {
        const distDir = joinPath(localPath, "dist");
        slotHandlers.set(key, async (relPath: string) => {
          const filePath = joinPath(distDir, relPath);
          if (filePath !== distDir && !filePath.startsWith(`${distDir}/`)) {
            return new Response("Not Found", { status: 404 });
          }
          try {
            const body = await readFile(filePath);
            return new Response(body, {
              status: 200,
              headers: {
                "content-type": contentTypeFor(filePath),
                "access-control-allow-origin": "*",
              },
            });
          } catch {
            return new Response("Not Found", { status: 404 });
          }
        });
      }
      if (slotHandlers.size > 0) {
        app.all("/__dev/slots/:key/*", async (c: Context<HonoEnv>) => {
          const key = c.req.param("key");
          if (!key) return c.text("Not Found", 404);
          const handler = slotHandlers.get(key);
          if (!handler) return c.text("Not Found", 404);
          const prefix = `/__dev/slots/${key}`;
          const relPath = c.req.path.slice(prefix.length) || "/";
          return handler(relPath);
        });
        logger.info(
          `[Dev] serving ${slotHandlers.size} backend slot dist(s) at /__dev/slots/{key} (host paths)`,
        );
      }
    }

    if (ssrEnabled) {
      const bootState = yield* snapshot.get;
      const boot = yield* Effect.exit(composeUi(config, bootState.composeState));
      if (Exit.isFailure(boot)) {
        const cause = Cause.squash(boot.cause);
        compositionHealth.status = "failed";
        compositionHealth.error = cause instanceof Error ? cause.message : String(cause);
        logger.error("[Server] Boot SSR composition FAILED — health stays degraded:", cause);
        if (!isDev) {
          logger.error("[Server] Exiting so the deploy rolls back");
          process.exit(1);
        }
      } else {
        compositionHealth.status = "ready";
        compositionHealth.digest = boot.value.digest;
        logger.info(`[Server] SSR composition ready (digest ${boot.value.digest})`);
      }
    }

    app.get("/health", async (c: Context<HonoEnv>) => {
      const apiReady = apiProxyMode || Boolean(plugins.api?.router && plugins.status.available);
      const composeOk = !ssrEnabled || compositionHealth.status === "ready";
      const probeFailed = compositionHealth.selfProbe?.status === "failed";
      const serving = await getServingState();
      const pendingRestart = await getPendingRestart();
      const watchLedger = await getWatchLedger();
      const snapshotBoot = getSnapshotBootHealth(bootedFromSnapshot, serving.pointer !== undefined);
      return c.json(
        {
          status:
            apiReady && composeOk && !probeFailed && compositionHealth.status !== "failed"
              ? "ready"
              : "degraded",
          api: apiProxyMode || plugins.api ? "ready" : "unavailable",
          auth: plugins.auth ? "ready" : "unavailable",
          ssr: compositionHealth,
          snapshot: {
            ...snapshotBoot,
            ...(watchLedger.failureStreak > 0 ? { adopt: watchLedger } : {}),
          },
          ...(serving.restartRequired?.length
            ? {
                restartRequired: serving.restartRequired,
                warning:
                  "boot-frozen slots changed pin — the swap cannot adopt them; restart to serve the adopted generation",
              }
            : {}),
          ...(pendingRestart.length
            ? {
                pendingRestart,
                note: "a published generation is held — boot-frozen slots moved pin and the coherence guard refuses a partial swap; restart (replace the instance) to serve UI and backends together",
              }
            : {}),
          ...(plugins.status.error ? { error: plugins.status.error } : {}),
          ...(plugins.status.failures.length > 0 ? { failures: plugins.status.failures } : {}),
          ...(plugins.status.warnings.length > 0 ? { warnings: plugins.status.warnings } : {}),
          ...(devAdopt.generations.size > 0
            ? {
                devAdopt: {
                  generations: Object.fromEntries(devAdopt.generations),
                  note: "dev plugin adopt (ADR 0051) — in-process plugin generations the dev serving plane has adopted past the boot build",
                },
              }
            : {}),
        },
        compositionHealth.status === "failed" ? 503 : 200,
      );
    });

    app.get("/.well-known/version", async (c: Context<HonoEnv>) => {
      const payload = await Effect.runPromiseWith(effectContext)(
        Effect.gen(function* () {
          const state = yield* snapshot.get;
          const watch = yield* Effect.serviceOption(SnapshotWatch);
          const coordinator = yield* Effect.serviceOption(SnapshotCoordinator);
          const lastOutcome = Option.isSome(watch) ? watch.value.lastOutcome : undefined;
          const adoptLedger = Option.isSome(watch) ? watch.value.adoptLedger : undefined;
          const lastReplacement = Option.isSome(watch) ? watch.value.lastReplacement : undefined;
          const pendingRestart = Option.isSome(coordinator)
            ? yield* coordinator.value.pendingRestart
            : [];
          const events = clientEventTally();
          const health = {
            api:
              apiProxyMode || (plugins.api?.router && plugins.status.available)
                ? ("ready" as const)
                : ("unavailable" as const),
            auth: plugins.auth ? ("ready" as const) : ("unavailable" as const),
            ssr: compositionHealth.status,
            pluginFailures: plugins.status.failures.length,
            pluginWarnings: plugins.status.warnings.length,
          };
          const verdict = convergenceVerdict({
            servedPointerDigest: state.pointer ? pointerDigest(state.pointer as never) : null,
            watchLastOutcome: lastOutcome ?? null,
            watchFailureStreak: adoptLedger?.failureStreak ?? null,
            restartRequired: state.restartRequired ?? [],
            pendingRestart,
            clientEvents: {
              hydrateErrors: events.hydrateErrors,
              composePayloadMalformed: events.composePayloadMalformed,
              facadeFailures: events.facadeFailures,
            },
            hostHealth: health,
          });
          return {
            verdict,
            health,
            clientEvents: {
              total: events.total,
              overflow: events.overflow,
              hydrateErrors: events.hydrateErrors,
              composePayloadMalformed: events.composePayloadMalformed,
              facadeFailures: events.facadeFailures,
            },
            deploymentDigest: state.config.deploymentDigest ?? state.deploymentDigest,
            bootId: boot.id,
            startedAt: boot.startedAt,
            pointerDigest: state.pointer ? pointerDigest(state.pointer as never) : undefined,
            remotes: state.pointer ? remoteDigests(state.pointer as never) : {},
            ...(state.restartRequired?.length
              ? {
                  restartRequired: state.restartRequired,
                  note: "boot-frozen slots changed pin — the swap cannot adopt them; restart to serve the adopted generation",
                }
              : {}),
            ...(pendingRestart.length
              ? {
                  pendingRestart,
                  note: "a published generation is held — boot-frozen slots moved pin and the coherence guard refuses a partial swap; restart (replace the instance) to serve UI and backends together",
                }
              : {}),
            ...(platform
              ? {
                  build: {
                    frameworkVersion: platform.frameworkVersion,
                    everyPluginVersion: platform.everyPluginVersion,
                    gitSha: platform.gitSha,
                    image: platform.image,
                  },
                }
              : {}),
            ...(lastOutcome !== undefined
              ? {
                  watch: {
                    lastOutcome,
                    ...(adoptLedger && adoptLedger.failureStreak > 0
                      ? {
                          adopt: {
                            failureStreak: adoptLedger.failureStreak,
                            ...(adoptLedger.streakDigest
                              ? { digest: adoptLedger.streakDigest }
                              : {}),
                            ...(adoptLedger.streakSince !== undefined
                              ? { streakSince: adoptLedger.streakSince }
                              : {}),
                            ...(adoptLedger.lastFailure
                              ? { lastFailure: adoptLedger.lastFailure }
                              : {}),
                          },
                        }
                      : {}),
                    ...(lastReplacement ? { lastReplacement } : {}),
                  },
                }
              : {}),
          };
        }),
      );
      return c.json(payload, { headers: { "cache-control": "public, max-age=30" } });
    });

    mountTlsAskRoute(app, config);

    app.route("/", createCompositionEventsRoute());
    app.route("/", createDevErrorsRoute());

    const loadingState: HealthLoadingState = {
      status: "ready",
      startTime: yield* Clock.currentTimeMillis,
      milestones: [],
      error: null,
      ssrEnabled,
    };

    app.get("/.well-known/mcp.json", (c: Context<HonoEnv>) => {
      const descriptor = buildMcpDescriptor(new URL(c.req.url).origin);
      if (!descriptor) return c.notFound();
      return c.json(descriptor);
    });

    app.get("/.well-known/agent-card.json", (c: Context<HonoEnv>) => {
      const card = buildAgentCard(new URL(c.req.url).origin);
      if (!card) return c.notFound();
      return c.json(card);
    });

    app.on(["GET", "HEAD"], "*", createStaticAssetProxyHandler(config, getBaseConfig));

    const sessionMiddleware = createSessionMiddleware(plugins);

    if (isDev) {
      app.use("/api/auth/*", async (c, next) => {
        await next();
        const setCookie = c.res.headers.get("set-cookie");
        if (setCookie) {
          c.res.headers.set("set-cookie", setCookie.replace(/;\s*Secure/gi, ""));
        }
      });
    }

    registerAuthHandler(app, plugins);
    const rpcServing = yield* Effect.promise(() =>
      setupApiRoutes(app, config, plugins, sessionMiddleware, loadingState),
    );

    const devAdopt = yield* forkDevPluginAdopt({ config, plugins, serving: rpcServing });

    app.use("/*", sessionMiddleware);

    app.get(
      "*",
      createSsrFallbackHandler(config, plugins, CSP_STRICT, getServingState, (effect) =>
        Effect.runPromiseWith(effectContext)(
          Effect.provideService(
            Effect.provideService(effect, FederationContainers, federationContainers),
            FederationLoader,
            federationLoader,
          ),
        ),
      ),
    );

    const startHttpServer = () => {
      const hostname = process.env.HOST || "0.0.0.0";

      const proxiedFetch: typeof app.fetch = (req, env, executionCtx) => {
        const url = new URL(req.url);
        const forwardedProto = req.headers.get("x-forwarded-proto");
        const forwardedHost = req.headers.get("x-forwarded-host");

        if (forwardedProto) {
          url.protocol = forwardedProto;
        }
        if (forwardedHost) {
          url.host = forwardedHost;
        }

        if (forwardedProto || forwardedHost) {
          // KEEP: `new Request(url, req)` (Request-as-init) throws
          // "Illegal invocation" on Node ≥ 26's undici — copy explicitly.
          const hasBody = req.method !== "GET" && req.method !== "HEAD";
          req = new Request(url, {
            method: req.method,
            headers: req.headers,
            ...(hasBody ? { body: req.body, duplex: "half" } : {}),
          });
        }

        return app.fetch(req, env, executionCtx);
      };

      const server = serve({ fetch: proxiedFetch, port, hostname }, () => {
        logger.info(
          `[Server] Host ${isDev ? "dev" : "production"} server running at http://${hostname}:${port}`,
        );
        onReady?.();
        void (async () => {
          compositionHealth.selfProbe = { status: "pending" };
          try {
            const origin = `http://${hostname === "0.0.0.0" ? "127.0.0.1" : hostname}:${port}`;
            const [health, root] = await Promise.all([
              fetch(`${origin}/health`),
              ssrEnabled && compositionHealth.status === "ready"
                ? fetch(`${origin}/`)
                : Promise.resolve(null),
            ]);
            if (!health.ok) throw new Error(`self-probe /health returned ${health.status}`);
            if (root && !root.ok) throw new Error(`self-probe / returned ${root.status}`);
            if (root && !(await root.text()).includes("window.__RUNTIME_CONFIG__")) {
              throw new Error(
                "self-probe / rendered without the client bootstrap (window.__RUNTIME_CONFIG__)",
              );
            }
            compositionHealth.selfProbe = { status: "passed" };
            logger.info("[Server] Live self-probe passed");
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            compositionHealth.selfProbe = { status: "failed", error: message };
            logger.error(
              "[Server] Live self-probe FAILED — the server accepted the connection but a root render failed:",
              error,
            );
          }
        })();
      });
      return server;
    };

    const httpServer = startHttpServer();

    yield* Effect.callback<void, HostServerError>((resume) => {
      const onListening = () => resume(Effect.void);
      const onBindError = (error: Error) => {
        httpServer.removeAllListeners("error");
        httpServer.on("error", (later) => logger.error("[Server] HTTP server error:", later));
        resume(Effect.fail(new HostServerError({ cause: error })));
      };
      if (httpServer.listening) {
        onListening();
        return;
      }
      httpServer.once("listening", onListening);
      httpServer.once("error", onBindError);
    });

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* Effect.promise(() => closeMcpServer());
        yield* Effect.callback<void, never>((resume) => {
          logger.info("[Server] Closing HTTP server...");
          httpServer.close(() => {
            logger.info("[Server] HTTP server closed");
            resume(Effect.void);
          });
        });
      }),
    );

    return yield* Effect.never;
  });

export interface ServerInput {
  config: RuntimeConfig;
  port?: number;
  env?: Record<string, string>;
  /** Explicit server-scoped cache, primarily for integration fixtures. */
  composeCache?: UiComposeCacheState;
  /** The serving build's identity (#537) — surfaced on /.well-known/version. */
  platform?: PlatformBuildInfo;
}

export interface ServerHandle {
  ready: Promise<void>;
  shutdown: () => Promise<void>;
}

export const runServer = (input: ServerInput): ServerHandle => {
  if (input.port != null) {
    process.env.PORT = String(input.port);
  }
  if (input.env) {
    for (const [key, value] of Object.entries(input.env)) {
      process.env[key] = value;
    }
  }
  input.config.deploymentDigest = deploymentDigest(input.config);
  const ConfigLive = Layer.succeed(ConfigService, input.config);
  const AppLive = Layer.provideMerge(PluginsService.Live, ConfigLive);
  const SnapshotLive = RuntimeSnapshot.layer(
    input.composeCache ? { composeState: input.composeCache } : undefined,
  ).pipe(Layer.provide(ConfigLive));
  const SpineLive = Layer.succeed(IntegritySpine, makeSsrSpine());
  const CoordinatorLive = SnapshotCoordinator.layer.pipe(
    Layer.provide(SnapshotLive),
    Layer.provide(SpineLive),
  );
  const WatchLive = SnapshotWatch.layer(watchIntervalMs()).pipe(
    Layer.provide(CoordinatorLive),
    Layer.provide(SnapshotLive),
    Layer.provide(ConfigLive),
    Layer.provide(InstanceReplacement.layer),
    Layer.provide(SpineLive),
  );
  const ReconcilerLive = SnapshotReconciler.layer(watchIntervalMs()).pipe(
    Layer.provide(CoordinatorLive),
    Layer.provide(ConfigLive),
    Layer.provide(InstanceReplacement.layer),
    Layer.provide(SpineLive),
  );
  const telemetry = telemetryConfig(process.env);
  const ServerLive = Layer.mergeAll(
    Layer.provideMerge(SecurityMiddleware.Live, AppLive),
    FederationLifecycle.layer.pipe(Layer.provide(SpineLive)),
    Layer.provideMerge(CoordinatorLive, SnapshotLive),
    WatchLive,
    ReconcilerLive,
    ...(telemetry ? [telemetryLayer(telemetry)] : []),
    Logging.layer({ source: "host" }),
    Layer.succeed(References.MinimumLogLevel, minimumLogLevel()),
  );
  if (telemetry) {
    logger.info(`[Telemetry] OTLP → ${telemetry.baseUrl} (${telemetry.resource.serviceName})`);
  } else {
    logger.info("[Telemetry] off — OTEL_EXPORTER_OTLP_ENDPOINT unset");
  }

  // Each runtime reads the env as of its own make: the default ConfigProvider
  // is a Context.Reference whose fromEnv() default snapshots process.env once
  // per process, so a second runServer in the same process (integration
  // fixtures) would otherwise read the first server's PORT and secrets.
  // provideMerge keeps the provider IN the runtime context — the reference
  // default would otherwise win at effect-read time.
  const runtime = ManagedRuntime.make(
    Layer.provideMerge(
      ServerLive,
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ ...process.env })),
    ),
  );
  let programFiber: Fiber.Fiber<void, Config.ConfigError | HostServerError> | null = null;

  const ready = new Promise<void>((resolveReady, rejectReady) => {
    const serverEffect = createStartServer(() => resolveReady(), input.platform).pipe(
      Effect.mapError((cause) => new HostServerError({ cause })),
    );

    const program = Effect.gen(function* () {
      const handle = yield* FiberHandle.make<void, HostServerError>();
      yield* FiberHandle.run(handle, serverEffect);
      yield* FiberHandle.join(handle);
    }).pipe(
      Effect.scoped,
      Effect.mapError((cause) => new HostServerError({ cause })),
    );

    const fiber = runtime.runFork(program);
    programFiber = fiber;

    fiber.addObserver((exit) => {
      if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
        rejectReady(Cause.squash(exit.cause));
      }
    });
  });

  const shutdown = async () => {
    logger.info("[Server] Shutting down...");

    if (programFiber) {
      await Effect.runPromise(
        Fiber.interrupt(programFiber).pipe(Effect.timeout("5 seconds"), Effect.ignore),
      );
    }

    if (telemetry) {
      await runtime
        .runPromise(
          Effect.gen(function* () {
            const flusher = yield* OtlpExporter.Flusher;
            yield* flusher.flush;
          }).pipe(Effect.timeoutOption(Duration.seconds(3)), Effect.ignore),
        )
        .catch(() => undefined);
    }

    await runtime.dispose();
    logger.info("[Server] Shutdown complete");
  };

  return { ready, shutdown };
};

export const runServerBlocking = async (input: ServerInput) => {
  const handle = runServer(input);

  const forceExit = () => {
    logger.info("\n[Server] Force exit");
    process.exit(0);
  };

  const gracefulShutdown = () => {
    const timeout = setTimeout(forceExit, 5000);
    handle
      .shutdown()
      .then(() => {
        clearTimeout(timeout);
        process.exit(0);
      })
      .catch(() => {
        clearTimeout(timeout);
        process.exit(1);
      });
  };

  process.on("uncaughtException", (err) => {
    logger.error("[Server] Uncaught exception:", err);
  });

  process.on("unhandledRejection", (reason) => {
    logger.error("[Server] Unhandled rejection:", reason);
  });

  process.on("SIGINT", gracefulShutdown);
  process.on("SIGTERM", gracefulShutdown);

  watchParentPipe(gracefulShutdown);

  try {
    await handle.ready;
    await new Promise(() => {});
  } catch (err) {
    logger.error("[Server] Failed to start:", err);
    process.exit(1);
  }
};
