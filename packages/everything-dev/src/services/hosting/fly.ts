import { createHash } from "node:crypto";
import * as Fly from "@alchemy.run/fly";
import * as Neon from "@alchemy.run/neon";
import { postgresState } from "@alchemy.run/sql/PostgresState";
import {
  type Credentials,
  CredentialsFromEnv,
  credentials as flyCredentials,
} from "@distilled.cloud/fly-io";
import type { Machine } from "@distilled.cloud/fly-io/machines";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Alchemy from "alchemy";
import { AlchemyContext, AlchemyContextLive, RandomProvider, Stage } from "alchemy";
import { AdoptPolicy } from "alchemy/AdoptPolicy";
import { ArtifactStore, createArtifactStore } from "alchemy/Artifacts";
import { AuthProvidersLive } from "alchemy/Auth/Registry";
import * as Deploy from "alchemy/Deploy";
import * as Destroy from "alchemy/Destroy";
import * as Interaction from "alchemy/Interaction";
import * as State from "alchemy/State";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import { Clock, Context, Duration, Effect, Layer, Redacted } from "effect";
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

export interface FlyHostingOptions {
  readonly region?: string | undefined;
  /** Explicit Fly org for the stage app — forwarded to Fly.App's orgSlug (#1835). */
  readonly org?: string | undefined;
  readonly internalPort?: number | undefined;
  readonly healthPath?: string | undefined;
  readonly healthTimeout?: Duration.Input | undefined;
  readonly healthInterval?: Duration.Input | undefined;
  readonly guest?: { readonly cpuKind: string; readonly cpus: number; readonly memoryMb: number };
  readonly data?: "pglite" | "neon" | undefined;
  readonly neonOrgId?: string | undefined;
  readonly neonHistoryRetentionSeconds?: number | undefined;
  readonly stateDir?: string | undefined;
  /**
   * Postgres connection string for the shared alchemy state store (#1233) —
   * stage state leaves local files so platform-side convergence sees every
   * stage. Absent: localState (single-operator legacy behavior).
   */
  readonly stateDatabaseUrl?: string | undefined;
  readonly adopt?: boolean | undefined;
  readonly apiKey?: string | undefined;
}

const DEFAULT_INTERNAL_PORT = 4100;
const DEFAULT_HEALTH_PATH = "/health";
const DEFAULT_HEALTH_TIMEOUT: Duration.Input = "180 seconds";
const DEFAULT_HEALTH_INTERVAL: Duration.Input = "2 seconds";
const DEFAULT_REGION = "iad";
const STACK_NAME = "BosStages";
const DEFAULT_GUEST = { cpuKind: "shared", cpus: 2, memoryMb: 2048 };

export const flyAppName = (stage: string): string => {
  const sanitized = stage
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]/g, "-")
    .replaceAll(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 17);
  const suffix = createHash("sha256").update(stage).digest("hex").slice(0, 6);
  return `bos-${sanitized || "runtime"}-${suffix}`;
};

const flyPublicUrl = (appName: string): string => `https://${appName}.fly.dev`;

const isUnderOwnZone = (hostname: string): boolean => {
  const gateway = process.env.BOS_GATEWAY;
  if (!gateway) return false;
  return hostname === gateway || hostname.endsWith(`.${gateway}`);
};

const describeFlyError = (error: unknown): string => {
  const record = error as { message?: unknown; reason?: unknown; detail?: unknown } | null;
  for (const key of ["message", "reason", "detail"] as const) {
    const value = record?.[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return error instanceof Error ? error.message : String(error);
};

const isNotFoundTag = (error: unknown): boolean => (error as { _tag?: string })._tag === "NotFound";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";

const cloudflareRequest = async <T>(
  path: string,
  token: string,
  init?: { method: string; body: string },
): Promise<T> => {
  const response = await fetch(`${CLOUDFLARE_API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
  const body = (await response.json()) as {
    success: boolean;
    errors?: Array<{ message: string }>;
    result?: T;
  };
  if (!response.ok || !body.success) {
    const detail =
      body.errors?.map((error) => error.message).join("; ") ?? `HTTP ${response.status}`;
    throw new Error(`Cloudflare DNS API ${path}: ${detail}`);
  }
  return body.result as T;
};

const cloudflareZoneAlias = (input: { name: string; ipv4: string; token: string }) =>
  Effect.tryPromise({
    try: async () => {
      const labels = input.name.split(".");
      let zoneId: string | undefined;
      for (let index = 0; index < labels.length - 1 && !zoneId; index++) {
        const candidate = labels.slice(index).join(".");
        zoneId = (
          await cloudflareRequest<Array<{ id: string }>>(
            `/zones?name=${encodeURIComponent(candidate)}`,
            input.token,
          )
        )[0]?.id;
      }
      if (!zoneId) {
        throw new Error(`no Cloudflare zone matches the stage domain ${input.name}`);
      }
      const record = { type: "A", name: input.name, content: input.ipv4, proxied: false };
      const existing = (
        await cloudflareRequest<Array<{ id: string }>>(
          `/zones/${zoneId}/dns_records?type=A&name=${encodeURIComponent(input.name)}`,
          input.token,
        )
      )[0];
      await cloudflareRequest(
        existing ? `/zones/${zoneId}/dns_records/${existing.id}` : `/zones/${zoneId}/dns_records`,
        input.token,
        { method: existing ? "PATCH" : "POST", body: JSON.stringify(record) },
      );
    },
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  });

const aliasOwnZone = (input: { domain: string; appName: string }) =>
  Effect.gen(function* () {
    const token = process.env.CLOUDFLARE_API_TOKEN;
    if (token === undefined || token === "") {
      return yield* Effect.fail(
        new Error(
          "CLOUDFLARE_API_TOKEN is not set — required to alias an own-zone stage domain onto the Fly IP",
        ),
      );
    }
    const listIPs = yield* machines.listAppIPAssignments;
    const { ips } = yield* listIPs({ app_name: input.appName });
    const ipv4 =
      ips?.find((row) => row.type === "shared_v4" && row.ip !== undefined)?.ip ??
      ips?.find((row) => row.ip !== undefined)?.ip;
    if (ipv4 === undefined) {
      return yield* Effect.fail(
        new Error(
          `the Fly app ${input.appName} has no assigned IPv4 — cannot alias ${input.domain}`,
        ),
      );
    }
    yield* cloudflareZoneAlias({ name: input.domain, ipv4, token });
  });

const alchemyContextLayer = (options: FlyHostingOptions) =>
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

/** The stack's state store: shared Postgres when a state database is
 * configured (#1233), local files otherwise. */
const stackState = (options: FlyHostingOptions) =>
  options.stateDatabaseUrl
    ? postgresState({
        url: Effect.succeed(Redacted.make(options.stateDatabaseUrl)),
      })
    : State.localState();

const runtimeLayer = (options: FlyHostingOptions, stage: string) =>
  Layer.mergeAll(
    alchemyContextLayer(options),
    Interaction.layerNonInteractive(),
    Layer.succeed(ArtifactStore, createArtifactStore()),
    Layer.succeed(AdoptPolicy, options.adopt ?? false),
    Layer.succeed(Stage, stage),
    AuthProvidersLive,
    stackState(options),
  ).pipe(Layer.provideMerge(platformLayer));

const machineServices = (internalPort: number) => [
  {
    protocol: "tcp" as const,
    internalPort,
    ports: [
      { port: 80, handlers: ["http" as const], forceHttps: true },
      { port: 443, handlers: ["tls" as const, "http" as const] },
    ],
    checks: [
      {
        type: "http" as const,
        port: internalPort,
        path: DEFAULT_HEALTH_PATH,
        interval: "10s",
        timeout: "2s",
        gracePeriod: "30s",
      },
    ],
  },
];

const stageStack = (stage: string, descriptor: RuntimeDescriptor, options: FlyHostingOptions) =>
  Alchemy.Stack(
    STACK_NAME,
    {
      providers: Layer.mergeAll(
        Fly.providers(),
        RandomProvider(),
        ...(options.data === "neon" ? [Neon.providers()] : []),
      ).pipe(Layer.provide(Layer.succeed(Stage, stage))),
      state: stackState(options),
    },
    Effect.gen(function* () {
      const app = yield* Fly.App("Runtime", {
        name: flyAppName(stage),
        ...(options.org ? { orgSlug: options.org } : {}),
      });
      yield* Fly.IpAssignment("Public", { app, type: "shared_v4" });

      const domain = descriptor.identityEnv.BASE_URL
        ? new URL(descriptor.identityEnv.BASE_URL).hostname
        : undefined;
      if (domain) {
        yield* Fly.Certificate("Cert", { app, hostname: domain, kind: "acme" });
      }

      const dataEnv =
        options.data === "neon"
          ? yield* Effect.gen(function* () {
              const project = yield* Neon.Project("Data", {
                name: `${flyAppName(stage)}-db`,
                orgId: options.neonOrgId ?? process.env.NEON_ORG_ID,
                historyRetentionSeconds: options.neonHistoryRetentionSeconds ?? 21600,
              });
              const api = yield* Neon.Branch("Api", { project });
              const auth = yield* Neon.Branch("Auth", { project });
              return {
                API_DATABASE_URL: api.connectionUri,
                AUTH_DATABASE_URL: auth.connectionUri,
              };
            })
          : {};

      const stageSecret = descriptor.identityEnv.BETTER_AUTH_SECRET
        ? undefined
        : yield* Effect.map(Alchemy.Random("auth-secret"), (rand) => rand.text);
      if (stageSecret) {
        yield* Fly.Secret("BETTER_AUTH_SECRET", { app, value: stageSecret });
      }

      const machine = yield* Fly.Machine("Machine", {
        app,
        region: options.region ?? DEFAULT_REGION,
        image: descriptor.image,
        env: {
          ...descriptor.identityEnv,
          ...dataEnv,
          BASE_URL: descriptor.identityEnv.BASE_URL ?? flyPublicUrl(flyAppName(stage)),
        },
        guest: options.guest ?? DEFAULT_GUEST,
        services: machineServices(options.internalPort ?? DEFAULT_INTERNAL_PORT),
        deploy: { strategy: "bluegreen", healthTimeout: "300 seconds" },
      });
      return { url: app.url, appName: app.appName, machineId: machine.machineId };
    }),
  );

const opsLayerFor = (apiKey: string | undefined) =>
  apiKey
    ? Layer.mergeAll(flyCredentials({ apiKey: Redacted.make(apiKey) }), FetchHttpClient.layer)
    : Layer.mergeAll(CredentialsFromEnv, FetchHttpClient.layer);

const observedImage = (machine: Machine): string | undefined => {
  const ref = machine.image_ref;
  if (!ref?.repository) return undefined;
  return ref.tag ? `${ref.repository}:${ref.tag}` : ref.repository;
};

export const flyStageTeardownLayer = (
  options: FlyHostingOptions = {},
): Layer.Layer<StageTeardown> =>
  Layer.effect(
    StageTeardown,
    Effect.succeed(
      StageTeardown.of({
        destroy: (stage) =>
          Destroy.destroy({
            stack: stageStack(stage, { stage, image: "", identityEnv: {} }, options),
            stage,
            dev: false,
          }).pipe(
            Effect.provide(runtimeLayer(options, stage)),
            Effect.asVoid,
            Effect.mapError(
              (error) =>
                new HostingOperationFailed({
                  stage,
                  operation: "destroy",
                  reason: describeFlyError(error),
                }),
            ),
          ),
      }),
    ),
  );

const bootStateOf = (
  appName: string,
): Effect.Effect<string, unknown, Credentials | HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const listMachines = yield* machines.listMachines;
    const rows = yield* listMachines({ app_name: appName });
    const active = rows[rows.length - 1];
    return active?.state ?? "unknown";
  });

export const flyHostingAdapterLayer = (options: FlyHostingOptions = {}) => {
  const healthPath = options.healthPath ?? DEFAULT_HEALTH_PATH;
  const healthTimeoutMs = Duration.toMillis(
    Duration.fromInputUnsafe(options.healthTimeout ?? DEFAULT_HEALTH_TIMEOUT),
  );
  const healthInterval = Duration.fromInputUnsafe(
    options.healthInterval ?? DEFAULT_HEALTH_INTERVAL,
  );
  const opsLayer = opsLayerFor(options.apiKey);
  const withOps = <A, E>(
    effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ): Effect.Effect<A, E> => Effect.provide(effect, opsLayer) as Effect.Effect<A, E>;

  return Layer.effect(
    HostingAdapter,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;

      const waitForHealth = Effect.fn("FlyHostingAdapter.waitForHealth")(function* (
        stage: string,
        url: string,
      ) {
        const deadline = (yield* Clock.currentTimeMillis) + healthTimeoutMs;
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
          yield* Effect.sleep(healthInterval);
        }
      });

      const deployDescriptor = (
        descriptor: RuntimeDescriptor,
      ): Effect.Effect<DeployedInstance, DeployFailed | HealthTimeout, never> =>
        Effect.withSpan(
          Effect.gen(function* () {
            const stack = stageStack(descriptor.stage, descriptor, options);
            yield* Deploy.deploy({ stack, stage: descriptor.stage, dev: false }).pipe(
              Effect.provide(runtimeLayer(options, descriptor.stage)),
              Effect.mapError(
                (error) =>
                  new DeployFailed({
                    stage: descriptor.stage,
                    reason: describeFlyError(error),
                  }),
              ),
            );
            const domain = descriptor.identityEnv.BASE_URL
              ? new URL(descriptor.identityEnv.BASE_URL).hostname
              : undefined;
            if (domain !== undefined && isUnderOwnZone(domain)) {
              yield* withOps(aliasOwnZone({ domain, appName: flyAppName(descriptor.stage) })).pipe(
                Effect.mapError(
                  (reason) =>
                    new DeployFailed({
                      stage: descriptor.stage,
                      reason: describeFlyError(reason),
                    }),
                ),
              );
            }
            const url = flyPublicUrl(flyAppName(descriptor.stage));
            yield* waitForHealth(descriptor.stage, url).pipe(
              // A health timeout is ambiguous between "probe failing" and
              // "boot failing" (#1970): a crash-looping machine never reaches
              // `started`. Observe the machine state at timeout so the stage
              // failure can say which.
              Effect.catch((error) =>
                error._tag !== "HealthTimeout"
                  ? Effect.fail(error)
                  : Effect.gen(function* () {
                      const bootState = yield* withOps(
                        bootStateOf(flyAppName(descriptor.stage)),
                      ).pipe(Effect.orElseSucceed(() => undefined as string | undefined));
                      return yield* bootState
                        ? new HealthTimeout({
                            stage: error.stage,
                            url: error.url,
                            attempts: error.attempts,
                            ...(error.lastError ? { lastError: error.lastError } : {}),
                            bootState,
                          })
                        : error;
                    }),
              ),
            );
            return { stage: descriptor.stage, url };
          }) as Effect.Effect<DeployedInstance, DeployFailed | HealthTimeout, never>,
          "hosting.fly.deploy",
          { attributes: { "bos.stage": descriptor.stage } },
        );

      const current = (stage: string): Effect.Effect<InstanceSnapshot, HostingOperationFailed> =>
        Effect.withSpan(
          Effect.gen(function* () {
            const appName = flyAppName(stage);
            const listMachines = yield* machines.listMachines;
            const rows = yield* listMachines({ app_name: appName });
            const live = rows.filter((row) => row.state === "started");
            const active = live[live.length - 1] ?? rows[0];
            return {
              stage,
              running: live.length > 0,
              url: live.length > 0 ? flyPublicUrl(appName) : undefined,
              image: active ? observedImage(active) : undefined,
            } satisfies InstanceSnapshot;
          }).pipe(
            withOps,
            Effect.catchIf(isNotFoundTag, () =>
              Effect.succeed({
                stage,
                running: false,
                url: undefined,
                image: undefined,
              } satisfies InstanceSnapshot),
            ),
            Effect.mapError(
              (error) =>
                new HostingOperationFailed({
                  stage,
                  operation: "current",
                  reason: describeFlyError(error),
                }),
            ),
          ),
          "hosting.fly.current",
          { attributes: { "bos.stage": stage } },
        );

      const restart = (
        stage: string,
      ): Effect.Effect<
        DeployedInstance,
        InstanceNotFound | HealthTimeout | HostingOperationFailed
      > =>
        Effect.withSpan(
          Effect.gen(function* () {
            const appName = flyAppName(stage);
            const listMachines = yield* machines.listMachines;
            const rows = yield* listMachines({ app_name: appName });
            if (rows.length === 0) {
              return yield* new InstanceNotFound({ stage });
            }
            for (const machine of rows) {
              const restartMachine = yield* machines.restartMachine;
              yield* restartMachine({ app_name: appName, machine_id: machine.id ?? "" });
            }
            const url = flyPublicUrl(appName);
            yield* waitForHealth(stage, url);
            return { stage, url };
          }).pipe(
            withOps,
            Effect.mapError((error): InstanceNotFound | HealthTimeout | HostingOperationFailed => {
              if (isNotFoundTag(error)) return new InstanceNotFound({ stage });
              if (error instanceof InstanceNotFound || error instanceof HealthTimeout) return error;
              return new HostingOperationFailed({
                stage,
                operation: "restart",
                reason: describeFlyError(error),
              });
            }),
          ),
          "hosting.fly.restart",
          { attributes: { "bos.stage": stage } },
        );

      const stop = (
        stage: string,
      ): Effect.Effect<void, InstanceNotFound | HostingOperationFailed> =>
        Effect.withSpan(
          Effect.gen(function* () {
            const appName = flyAppName(stage);
            const listMachines = yield* machines.listMachines;
            const rows = yield* listMachines({ app_name: appName });
            const live = rows.filter((row) => row.state === "started");
            if (live.length === 0) {
              return yield* new InstanceNotFound({ stage });
            }
            for (const machine of live) {
              const stopMachine = yield* machines.stopMachine;
              yield* stopMachine({ app_name: appName, machine_id: machine.id ?? "" });
            }
          }).pipe(
            withOps,
            Effect.mapError((error): InstanceNotFound | HostingOperationFailed => {
              if (isNotFoundTag(error)) return new InstanceNotFound({ stage });
              if (error instanceof InstanceNotFound) return error;
              return new HostingOperationFailed({
                stage,
                operation: "stop",
                reason: describeFlyError(error),
              });
            }),
          ),
          "hosting.fly.stop",
          { attributes: { "bos.stage": stage } },
        );

      return HostingAdapter.of({ deploy: deployDescriptor, current, restart, stop });
    }),
  ).pipe(Layer.provide(opsLayer)) as Layer.Layer<HostingAdapter>;
};

export const flyHostingLayers = (
  options: FlyHostingOptions = {},
): Layer.Layer<HostingAdapter | StageTeardown> =>
  Layer.mergeAll(
    flyHostingAdapterLayer(options) as Layer.Layer<HostingAdapter>,
    flyStageTeardownLayer(options) as Layer.Layer<StageTeardown>,
  );
