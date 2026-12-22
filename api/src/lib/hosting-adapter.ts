import type { ConfigError } from "@distilled.cloud/fly-io/Errors";
import type { State } from "alchemy/State";
import { Effect, Layer } from "effect";
import {
  DeployFailed,
  HostingAdapter,
  HostingOperationFailed,
  StageTeardown,
} from "everything-dev/hosting";

export type HostingSubstrate = "docker" | "fly";

export interface FlyStageOptions {
  readonly region?: string | undefined;
  readonly data?: "pglite" | "neon" | undefined;
}

/**
 * The Alchemy state layer the stages share (Plan 125 Phase 1) —
 * `PostgresStateLayer`, so the api server and CI deploys read and write one
 * record of what is deployed.
 */
export interface HostingStateOptions {
  readonly state?: Layer.Layer<State> | undefined;
}

export const unavailableHostingLayers = (
  reason: string,
): Layer.Layer<HostingAdapter | StageTeardown> =>
  Layer.mergeAll(
    Layer.succeed(
      HostingAdapter,
      HostingAdapter.of({
        deploy: (descriptor: RuntimeDescriptorLike) =>
          Effect.fail(new DeployFailed({ stage: descriptor.stage, reason })),
        current: (stage: string) =>
          Effect.fail(new HostingOperationFailed({ stage, operation: "current", reason })),
        restart: (stage: string) =>
          Effect.fail(new HostingOperationFailed({ stage, operation: "restart", reason })),
        stop: (stage: string) =>
          Effect.fail(new HostingOperationFailed({ stage, operation: "stop", reason })),
      }),
    ),
    Layer.succeed(
      StageTeardown,
      StageTeardown.of({
        destroy: (stage: string) =>
          Effect.fail(new HostingOperationFailed({ stage, operation: "destroy", reason })),
      }),
    ),
  );

interface RuntimeDescriptorLike {
  readonly stage: string;
}

export const hostingLayers = (
  substrate: HostingSubstrate,
  fly: FlyStageOptions,
  state: HostingStateOptions = {},
): Effect.Effect<Layer.Layer<HostingAdapter | StageTeardown, ConfigError>, Error> =>
  Effect.tryPromise({
    try: async () => {
      if (substrate === "fly") {
        const mod = await import("everything-dev/hosting/fly");
        return mod.flyHostingLayers({ region: fly.region, data: fly.data, state: state.state });
      }
      const mod = await import("everything-dev/hosting/docker");
      return mod.dockerHostingLayers({ adopt: true, state: state.state });
    },
    catch: (error) =>
      new Error(
        `The ${substrate} hosting adapter failed to load: ${error instanceof Error ? error.message : String(error)}`,
      ),
  });
