import { Effect } from "effect";
import type { ExecutionSpec, LeaseBinding, LeaseFailed, LeaseRuntime, LeaseState } from "./lease";
import {
  ImagePullFailed as ImagePullFailedError,
  LeaseFailed as LeaseFailedError,
  LeaseTimeout as LeaseTimeoutError,
} from "./lease";

/**
 * The fleet-machine binding (ADR 0079 decision 5) — today's deterministic
 * production substrate. Resolves the spec's runtime to a prepared builder
 * image and the spec's files+command to a job script, then runs one raw
 * Machines-client machine: create, run to exit, capture the combined output,
 * destroy. The machine carries auto-stop semantics and a TTL so a leaked
 * lease still dies — the service's reap is the first backstop, this is the
 * second. Nothing here leaks upward: the consumer sees a `LeaseRuntime`.
 */

/** The builder images, one per supported node major — platform-pinned, not spec-carried. */
export const builderImageFor = (nodeMajor: string): string =>
  `ghcr.io/everything-project/builder:node${nodeMajor}`;

export interface FlyMachineConfig {
  readonly name: string;
  readonly image: string;
  readonly guest: { readonly cpus: number; readonly memory_mb: number };
  readonly auto_stop: boolean;
  readonly ttl_seconds: number;
  readonly command: readonly string[];
}

/** The slice of the raw Fly Machines client a lease needs. The unit tests' fake implements this. */
export interface FlyMachinesApi {
  /** Create a machine and return its substrate id. */
  readonly create: (app: string, config: FlyMachineConfig) => Promise<string>;
  /** Wait for the machine's job to exit within `timeoutMs`; resolve its exit code. Rejects with `FlyWaitTimeout` at the deadline. */
  readonly waitExit: (app: string, machineId: string, timeoutMs: number) => Promise<number>;
  /** Fetch the job's combined output. */
  readonly logs: (app: string, machineId: string) => Promise<string>;
  readonly destroy: (app: string, machineId: string) => Promise<void>;
}

/** The wait deadline hit — the binding translates it to the seam's `LeaseTimeout` and destroys. */
export class FlyWaitTimeout extends Error {
  constructor() {
    super("the machine's job outlived the wait deadline");
    this.name = "FlyWaitTimeout";
  }
}

export interface FleetLeaseOptions {
  readonly app: string;
  readonly size?: { readonly cpus: number; readonly memory_mb: number } | undefined;
}

const SIZE_CLASSES = {
  small: { cpus: 1, memory_mb: 2048 },
  medium: { cpus: 2, memory_mb: 4096 },
  large: { cpus: 4, memory_mb: 8192 },
} as const;

const LEASE_EXIT_SENTINEL = "__LEASE_EXIT__";

/** The job script: materialize the files, run the command, emit the exit sentinel. */
export const jobScript = (spec: ExecutionSpec): readonly string[] => {
  const materialize = spec.files
    .map(
      (file) =>
        `mkdir -p "$(dirname ${JSON.stringify(file.path)})" && printf %s ${JSON.stringify(
          file.contentBase64,
        )} | base64 -d > ${JSON.stringify(file.path)}`,
    )
    .join(" && ");
  return [
    "/bin/sh",
    "-c",
    `${materialize} && { ${spec.command}; } ; echo ${LEASE_EXIT_SENTINEL}:$?`,
  ];
};

export const fleetLeaseBinding = (
  api: FlyMachinesApi,
  options: FleetLeaseOptions,
): LeaseBinding => ({
  name: "fleet-fly",
  start: (spec, leaseId) =>
    Effect.gen(function* () {
      const size = SIZE_CLASSES[spec.size ?? "small"];
      const machineName = `lease-${leaseId}`;
      const config: FlyMachineConfig = {
        name: machineName,
        image: builderImageFor(spec.runtime.node),
        guest: options.size ?? size,
        auto_stop: true,
        ttl_seconds: 3600,
        command: jobScript(spec),
      };
      const machineId = yield* Effect.tryPromise({
        try: () => api.create(options.app, config),
        catch: (cause) =>
          new ImagePullFailedError({
            leaseId,
            reason: `machine create failed: ${String(cause)}`,
          }),
      });
      let destroyed = false;
      const destroyOnce: LeaseRuntime["destroy"] = () =>
        Effect.gen(function* () {
          if (destroyed) return;
          destroyed = true;
          yield* Effect.tryPromise({
            try: () => api.destroy(options.app, machineId),
            catch: (cause) =>
              new LeaseFailedError({ leaseId, reason: `machine destroy failed: ${String(cause)}` }),
          });
        });

      return {
        status: (): Effect.Effect<LeaseState, LeaseFailed> =>
          Effect.tryPromise({
            try: async (): Promise<LeaseState> => {
              if (destroyed) return "exited" as const;
              const logs = await api.logs(options.app, machineId);
              return logs.includes(LEASE_EXIT_SENTINEL)
                ? ("exited" as const)
                : ("running" as const);
            },
            catch: (cause) =>
              new LeaseFailedError({ leaseId, reason: `status read failed: ${String(cause)}` }),
          }),
        logs: () =>
          Effect.tryPromise({
            try: () => api.logs(options.app, machineId),
            catch: (cause) =>
              new LeaseFailedError({ leaseId, reason: `log fetch failed: ${String(cause)}` }),
          }),
        run: (ttlMs) =>
          Effect.gen(function* () {
            const exitCode = yield* Effect.tryPromise({
              try: () => api.waitExit(options.app, machineId, ttlMs),
              catch: (cause) =>
                cause instanceof FlyWaitTimeout
                  ? cause
                  : new LeaseFailedError({
                      leaseId,
                      reason: `machine wait failed: ${String(cause)}`,
                    }),
            });
            const logs = yield* Effect.tryPromise({
              try: () => api.logs(options.app, machineId),
              catch: (cause) =>
                new LeaseFailedError({ leaseId, reason: `log fetch failed: ${String(cause)}` }),
            });
            yield* destroyOnce();
            return { logs, exitCode };
          }).pipe(
            Effect.catchIf(
              (error) => error instanceof FlyWaitTimeout,
              () =>
                Effect.gen(function* () {
                  yield* destroyOnce();
                  return yield* new LeaseTimeoutError({ leaseId, ttlMs });
                }),
            ),
          ),
        destroy: destroyOnce,
      };
    }),
});
