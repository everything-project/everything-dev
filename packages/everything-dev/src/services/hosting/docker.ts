/**
 * Docker dev-substrate `HostingAdapter` (ADR 0035).
 *
 * Alchemy is the control plane, embedded programmatically: each instance is
 * one Alchemy stack holding a `Docker.Container` resource, evaluated
 * in-process through `alchemy/Deploy`'s `deploy()` — the same plan/apply and
 * state-ledger semantics as `alchemy deploy` without a CLI subprocess. The
 * choice was deliberate: `Deploy.deploy` is a public programmatic API and
 * alchemy's own test harness (`@alchemy.run/test`) drives stacks exactly this
 * way, so idempotency comes from Alchemy's plan diffing (an unchanged
 * descriptor yields a no-op apply and never recreates the container) and the
 * ledger is Alchemy's local file state store under `stateDir`.
 * Stop/start/inspect go through the same provider's `Docker` service, so
 * every mutation flows through the one control plane — the adapter never
 * shells `docker` itself. Docker is the development/CI substrate only;
 * Railway and Fly adapters implement the same seam.
 *
 * The host port is deliberately ephemeral (`external: 0`): Docker binds a
 * free host port at container creation, the provider reports the resolved
 * mapping in the resource output, and the instance URL derives from it. The
 * binding is stable for the container's lifetime (stop/start preserves it);
 * only a re-create — i.e. a descriptor change — rebinds it.
 */

import * as Docker from "@alchemy.run/docker";
import * as Alchemy from "alchemy";
import {
  AlchemyContext,
  AlchemyContextLive,
  AuthProviders,
  RandomProvider,
  Stack,
  Stage,
} from "alchemy";
import { AdoptPolicy } from "alchemy/AdoptPolicy";
import { ArtifactStore, createArtifactStore } from "alchemy/Artifacts";
import * as Deploy from "alchemy/Deploy";
import * as Interaction from "alchemy/Interaction";
import * as State from "alchemy/State";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import { Clock, Context, Duration, Effect, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import {
  type DeployedInstance,
  DeployFailed,
  type HealthBodyVerdict,
  HealthTimeout,
  HostingAdapter,
  HostingOperationFailed,
  healthFromBody,
  InstanceNotFound,
  type InstanceSnapshot,
  type RuntimeDescriptor,
  StageTeardown,
} from "./adapter";

interface DockerHostingOptions {
  /** Container port the runtime serves HTTP on. */
  readonly containerPort?: number | undefined;
  /** Path polled for readiness after deploy/restart. */
  readonly healthPath?: string | undefined;
  /** Bounded window for the readiness poll. */
  readonly healthTimeout?: Duration.Input | undefined;
  /** Interval between readiness polls. */
  readonly healthInterval?: Duration.Input | undefined;
  /** Alchemy state ledger directory (defaults to `<cwd>/.alchemy`). */
  readonly stateDir?: string | undefined;
  /** Adopt pre-existing containers instead of failing on conflicts. */
  readonly adopt?: boolean | undefined;
  /** Alchemy stage scoping the state ledger. */
  readonly stage?: string | undefined;
  /**
   * Alchemy state layer for the stack. Omitted — the local file store,
   * which ties the record of what is deployed to the process that deploys.
   * Provided — the shared store (Plan 125 Phase 1), so the api server and CI
   * read and write one truth.
   */
  readonly state?: Layer.Layer<State.State> | undefined;
}

const DEFAULT_CONTAINER_PORT = 4100;
const DEFAULT_HEALTH_PATH = "/health";
const DEFAULT_HEALTH_TIMEOUT: Duration.Input = "90 seconds";
const DEFAULT_HEALTH_INTERVAL: Duration.Input = "500 millis";
const DEFAULT_STAGE = "local";

interface ContainerInspect {
  readonly State: { readonly Status: string };
  readonly Config: { readonly Image: string };
  readonly NetworkSettings: {
    readonly Ports?:
      | Record<string, ReadonlyArray<{ readonly HostIp: string; readonly HostPort: string }> | null>
      | null
      | undefined;
  };
}

const containerName = (stage: string): string =>
  `bos-hosting-${stage.replaceAll(/[^a-zA-Z0-9_.-]/g, "-").toLowerCase()}`;

const stackName = (stage: string): string => `BosHosting-${containerName(stage)}`;

const describeHostError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isNotFound = (error: unknown): boolean =>
  error instanceof Error &&
  "reason" in error &&
  (error as { reason?: { _tag?: string } }).reason?._tag === "NotFound";

const alchemyContextLayer = (options: DockerHostingOptions) =>
  Layer.effect(
    AlchemyContext,
    Layer.build(AlchemyContextLive).pipe(
      Effect.map((context) => Context.get(context, AlchemyContext)),
      Effect.orDie,
      Effect.map((context) =>
        AlchemyContext.of({
          ...context,
          dev: false,
          adopt: options.adopt ?? false,
          dotAlchemy: options.stateDir ?? context.dotAlchemy ?? ".alchemy",
        }),
      ),
    ),
  );

const platformLayer = Layer.mergeAll(PlatformServices, FetchHttpClient.layer);

const runtimeLayer = (options: DockerHostingOptions) =>
  Layer.mergeAll(
    alchemyContextLayer(options),
    Interaction.layerNonInteractive(),
    Layer.succeed(ArtifactStore, createArtifactStore()),
    Layer.succeed(AdoptPolicy, options.adopt ?? false),
    Layer.succeed(AuthProviders, {}),
    options.state ?? State.localState(),
  ).pipe(Layer.provideMerge(platformLayer));

const dockerServiceLayer = (options: DockerHostingOptions) =>
  // eslint-disable-next-line effecttsgo/any-unknown-in-error-context -- alchemy's Docker.providers types its layer R as any
  Docker.providers().pipe(
    Layer.provide(
      Layer.succeed(Stack, {
        name: stackName("shared"),
        stage: options.stage ?? DEFAULT_STAGE,
        resources: {},
        bindings: {},
        actions: {},
      }),
    ),
    Layer.provide(Layer.succeed(Stage, options.stage ?? DEFAULT_STAGE)),
  );

export const dockerHostingAdapterLayer = (options: DockerHostingOptions = {}) =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- alchemy's Docker.providers() requirements resolve as any under tsgo; the seam's R is closed by the provides below
  Layer.effect(
    HostingAdapter,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const docker = yield* Docker.Docker;
      const containerPort = options.containerPort ?? DEFAULT_CONTAINER_PORT;
      const healthPath = options.healthPath ?? DEFAULT_HEALTH_PATH;
      const stage = options.stage ?? DEFAULT_STAGE;
      const runtime = runtimeLayer(options);

      const hostPortOf = (info: ContainerInspect): number | undefined => {
        const bindings = info.NetworkSettings.Ports?.[`${containerPort}/tcp`];
        const hostPort = bindings?.[0]?.HostPort;
        return hostPort === undefined || hostPort === "" ? undefined : Number(hostPort);
      };

      const hostUrl = (hostPort: number): string => `http://127.0.0.1:${hostPort}`;

      const inspectStage = (stage: string) => docker.container.inspect(containerName(stage));

      const waitForHealth = Effect.fn("DockerHostingAdapter.waitForHealth")(function* (
        stage: string,
        url: string,
      ) {
        const timeoutMs = Duration.toMillis(
          Duration.fromInputUnsafe(options.healthTimeout ?? DEFAULT_HEALTH_TIMEOUT),
        );
        const interval = Duration.fromInputUnsafe(
          options.healthInterval ?? DEFAULT_HEALTH_INTERVAL,
        );
        const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;
        let attempts = 0;
        let lastProbeError: string | undefined;
        while (true) {
          attempts += 1;
          const probe = yield* http.execute(HttpClientRequest.get(`${url}${healthPath}`)).pipe(
            Effect.flatMap((response) =>
              response.text.pipe(
                Effect.map((body) => healthFromBody(response.status, body)),
                Effect.catch(() =>
                  Effect.succeed({
                    ready: false,
                    note: `status ${response.status}, body unreadable`,
                  } satisfies HealthBodyVerdict),
                ),
              ),
            ),
            Effect.catch(() =>
              Effect.succeed({
                ready: false,
                note: "the health probe could not connect",
              } satisfies HealthBodyVerdict),
            ),
          );
          if (probe.ready) return url;
          lastProbeError = probe.note;
          if ((yield* Clock.currentTimeMillis) >= deadline) {
            return yield* new HealthTimeout({
              stage,
              url,
              attempts,
              ...(lastProbeError ? { lastError: lastProbeError } : {}),
            });
          }
          yield* Effect.sleep(interval);
        }
      });

      const snapshotOf = (stage: string, info: ContainerInspect): InstanceSnapshot => {
        const running = info.State.Status === "running";
        const port = running ? hostPortOf(info) : undefined;
        return {
          stage,
          running,
          url: port === undefined ? undefined : hostUrl(port),
          image: info.Config.Image,
        };
      };

      const ensureImage = (stage: string, image: string): Effect.Effect<void, DeployFailed> =>
        docker.image.pull(image).pipe(
          Effect.asVoid,
          Effect.catchTag("PlatformError", (pullError) =>
            // The pull speaks to a registry; a dev-built image may exist only
            // locally and never have been pushed — accept that, refuse anything else.
            docker.image.inspect(image).pipe(
              Effect.asVoid,
              Effect.mapError(
                (inspectError) =>
                  new DeployFailed({
                    stage,
                    reason:
                      `the image pin ${image} could not be pulled and is not present locally — ` +
                      `publish/push it or pass an image that exists ` +
                      `(pull: ${describeHostError(pullError)}; inspect: ${describeHostError(inspectError)})`,
                  }),
              ),
            ),
          ),
        );

      const deployDescriptor = (
        descriptor: RuntimeDescriptor,
      ): Effect.Effect<DeployedInstance, DeployFailed | HealthTimeout, never> =>
        // alchemy's Docker.providers types its layer R as any — the cast closes
        // the requirement seam the adapter contract demands (never).
        Effect.gen(function* () {
          yield* ensureImage(descriptor.stage, descriptor.image);
          const name = containerName(descriptor.stage);
          const stack = Alchemy.Stack(
            stackName(descriptor.stage),
            {
              // eslint-disable-next-line effecttsgo/any-unknown-in-error-context -- alchemy's Docker.providers types its layer R as any
              providers: Layer.mergeAll(Docker.providers(), RandomProvider()),
              state: options.state ?? State.localState(),
            },
            Effect.gen(function* () {
              const stageSecret = descriptor.identityEnv.BETTER_AUTH_SECRET
                ? undefined
                : yield* Effect.map(Alchemy.Random("auth-secret"), (rand) => rand.text);
              const container = yield* Docker.Container("runtime", {
                image: descriptor.image,
                name,
                environment: {
                  ...descriptor.identityEnv,
                  ...(descriptor.identityEnv.AUTH_DATABASE_URL ||
                  descriptor.identityEnv.AUTH_ALLOW_PGLITE_DEFAULT
                    ? {}
                    : { AUTH_ALLOW_PGLITE_DEFAULT: "1" }),
                  ...(stageSecret ? { BETTER_AUTH_SECRET: stageSecret } : {}),
                },
                labels: { "bos.hosting/stage": descriptor.stage },
                ports: [{ external: 0, internal: containerPort }],
                start: true,
                restart: "no",
              });
              return { container };
            }),
          );
          yield* Deploy.deploy({ stack, stage, dev: false }).pipe(
            Effect.provide(runtime),
            Effect.mapError(
              (error) =>
                new DeployFailed({
                  stage: descriptor.stage,
                  reason: describeHostError(error),
                }),
            ),
          );
          const info = yield* inspectStage(descriptor.stage).pipe(
            Effect.mapError(
              (error) =>
                new DeployFailed({
                  stage: descriptor.stage,
                  reason: describeHostError(error),
                }),
            ),
          );
          const port = hostPortOf(info);
          if (port === undefined) {
            return yield* new DeployFailed({
              stage: descriptor.stage,
              reason: `container published no host port for ${containerPort}/tcp`,
            });
          }
          const url = hostUrl(port);
          yield* waitForHealth(descriptor.stage, url);
          return { stage: descriptor.stage, url };
        }) as Effect.Effect<DeployedInstance, DeployFailed | HealthTimeout, never>;

      const current = (stage: string) =>
        inspectStage(stage).pipe(
          Effect.map((info) => snapshotOf(stage, info)),
          Effect.catchTag(
            "PlatformError",
            (error): Effect.Effect<InstanceSnapshot, HostingOperationFailed> =>
              isNotFound(error)
                ? Effect.succeed({ stage, running: false, url: undefined, image: undefined })
                : Effect.fail(
                    new HostingOperationFailed({
                      stage,
                      operation: "current",
                      reason: describeHostError(error),
                    }),
                  ),
          ),
        );

      const restart = (
        stage: string,
      ): Effect.Effect<
        DeployedInstance,
        InstanceNotFound | HealthTimeout | HostingOperationFailed
      > =>
        Effect.gen(function* () {
          const info = yield* inspectStage(stage);
          if (info.State.Status === "running") {
            yield* docker.container.stop(containerName(stage));
          }
          yield* docker.container.start(containerName(stage));
          const after = yield* inspectStage(stage);
          const port = hostPortOf(after);
          if (port === undefined) {
            return yield* new HostingOperationFailed({
              stage,
              operation: "restart",
              reason: `container published no host port for ${containerPort}/tcp`,
            });
          }
          const url = hostUrl(port);
          yield* waitForHealth(stage, url);
          return { stage, url };
        }).pipe(
          Effect.catchTag(
            "PlatformError",
            (error): Effect.Effect<DeployedInstance, InstanceNotFound | HostingOperationFailed> =>
              isNotFound(error)
                ? Effect.fail(new InstanceNotFound({ stage }))
                : Effect.fail(
                    new HostingOperationFailed({
                      stage,
                      operation: "restart",
                      reason: describeHostError(error),
                    }),
                  ),
          ),
        );

      const stop = (stage: string) =>
        docker.container.stop(containerName(stage)).pipe(
          Effect.asVoid,
          Effect.catchTag(
            "PlatformError",
            (error): Effect.Effect<void, InstanceNotFound | HostingOperationFailed> =>
              isNotFound(error)
                ? Effect.fail(new InstanceNotFound({ stage }))
                : Effect.fail(
                    new HostingOperationFailed({
                      stage,
                      operation: "stop",
                      reason: describeHostError(error),
                    }),
                  ),
          ),
        );

      return HostingAdapter.of({ deploy: deployDescriptor, current, restart, stop });
    }),
  ).pipe(
    // eslint-disable-next-line effecttsgo/any-unknown-in-error-context -- alchemy's Docker.providers types its layer R as any
    Layer.provide(dockerServiceLayer(options)),
    Layer.provide(runtimeLayer(options)),
  ) as Layer.Layer<HostingAdapter>;

export const dockerHostingLayers = (
  options: DockerHostingOptions = {},
): Layer.Layer<HostingAdapter | StageTeardown> =>
  Layer.mergeAll(
    dockerHostingAdapterLayer(options) as Layer.Layer<HostingAdapter>,
    dockerStageTeardownLayer().pipe(
      Layer.provide(dockerServiceLayer(options)),
      Layer.provide(runtimeLayer(options)),
    ) as Layer.Layer<StageTeardown>,
  );

export const dockerStageTeardownLayer = () =>
  Layer.effect(
    StageTeardown,
    Effect.gen(function* () {
      const docker = yield* Docker.Docker;
      return StageTeardown.of({
        destroy: (stage) =>
          docker.container.remove(containerName(stage), true).pipe(
            Effect.asVoid,
            Effect.catchTag(
              "PlatformError",
              (error): Effect.Effect<void, InstanceNotFound | HostingOperationFailed> =>
                isNotFound(error)
                  ? Effect.fail(new InstanceNotFound({ stage }))
                  : Effect.fail(
                      new HostingOperationFailed({
                        stage,
                        operation: "destroy",
                        reason: describeHostError(error),
                      }),
                    ),
            ),
          ),
      });
    }),
  );
