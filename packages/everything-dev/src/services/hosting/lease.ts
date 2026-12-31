import { createHash } from "node:crypto";
import { Context, Data, Deferred, Effect, Layer, Schema } from "effect";

/**
 * The one-shot execution seam (ADR 0079 decision 5) — a sibling seam to the
 * HostingAdapter: stages are state-bearing and converge; leases are ephemeral
 * and exit. `ExecutionSpec` describes **intent, not substrate** — runtime
 * versions, input files, a command, a size class. An OCI image ref never
 * crosses this seam: an image is a binding detail of one substrate. Whatever
 * substrate comes next (hosted sandbox providers, in-browser execution) is a
 * new binding behind `LeaseBinding`, not a rewrite.
 */

export interface ExecutionRuntime {
  /** The node major the job runs under — e.g. `"22"`. */
  readonly node: string;
}

export interface ExecutionFile {
  /** Relative posix path. */
  readonly path: string;
  readonly contentBase64: string;
}

/** The size class the job needs. Tier caps and usage rollups land with ticket 06. */
export type LeaseSize = "small" | "medium" | "large";

export interface ExecutionSpec {
  readonly runtime: ExecutionRuntime;
  readonly files: readonly ExecutionFile[];
  /** The job's shell command, run at the root of the materialized files. */
  readonly command: string;
  readonly size?: LeaseSize | undefined;
}

export const LEASE_SIZES: readonly LeaseSize[] = ["small", "medium", "large"];

export class LeaseFailed extends Schema.TaggedError<LeaseFailed>()("LeaseFailed", {
  leaseId: Schema.optional(Schema.String),
  reason: Schema.String,
}) {}

export class LeaseTimeout extends Schema.TaggedError<LeaseTimeout>()("LeaseTimeout", {
  leaseId: Schema.String,
  ttlMs: Schema.Finite,
}) {}

export class RuntimeUnsupported extends Schema.TaggedError<RuntimeUnsupported>()(
  "RuntimeUnsupported",
  {
    runtime: Schema.String,
    supported: Schema.Array(Schema.String),
  },
) {}

export class ImagePullFailed extends Schema.TaggedError<ImagePullFailed>()("ImagePullFailed", {
  leaseId: Schema.optional(Schema.String),
  reason: Schema.String,
}) {}

export type LeaseState = "starting" | "running" | "exited" | "succeeded" | "failed" | "expired";

export interface LeaseResult {
  readonly exitCode: number;
  /**
   * Content-addressed capture of the job's combined output — `sha256:<hex>`
   * over the bytes — so build results and agent sessions can cite their
   * execution record, substrate-independent by construction.
   */
  readonly logsRef: string;
}

/**
 * The handle a lease consumer holds. `logsRef` and `result` resolve once the
 * job exits; before that they read `undefined`. The substrate's machine id
 * never appears here — `id` is the lease's own id.
 */
export interface LeaseHandle {
  readonly id: string;
  readonly spec: ExecutionSpec;
  status(): Effect.Effect<LeaseState, LeaseFailed>;
  /** Resolves on exit; fails with `LeaseTimeout` at the TTL — the lease is destroyed, not left running. */
  wait(): Effect.Effect<LeaseResult, LeaseFailed | LeaseTimeout | ImagePullFailed>;
  /** The job's combined output so far (complete after `wait`). The runner parses its result envelope from this. */
  logs(): Effect.Effect<string, LeaseFailed>;
  logsRef(): string | undefined;
  result(): LeaseResult | undefined;
}

/**
 * The substrate half of the seam. A binding resolves the spec per substrate —
 * fleet machines resolve runtime+files to a prepared builder image + script;
 * a provider binding resolves the same spec to their sandbox runtime. Bindings
 * are selected at layer construction; nothing above this interface knows
 * which one runs.
 */
export interface LeaseRuntime {
  status(): Effect.Effect<LeaseState, LeaseFailed>;
  /** The job's combined output so far (complete once the job has exited). */
  logs(): Effect.Effect<string, LeaseFailed>;
  /** Run the job to exit within `ttlMs` — the substrate destroys its resources on the way out. */
  run(
    ttlMs: number,
  ): Effect.Effect<
    { readonly logs: string; readonly exitCode: number },
    LeaseFailed | LeaseTimeout | ImagePullFailed
  >;
  destroy(): Effect.Effect<void, LeaseFailed>;
}

export interface LeaseBinding {
  readonly name: string;
  start(
    spec: ExecutionSpec,
    leaseId: string,
  ): Effect.Effect<LeaseRuntime, RuntimeUnsupported | ImagePullFailed | LeaseFailed>;
}

export interface SandboxLeaseConfig {
  /** The lease's hard backstop — a leaked lease dies at the TTL even if nobody waits. */
  readonly ttlMs?: number | undefined;
  /** Max total decoded input bytes a spec may carry. Ticket 06 refines per-tier. */
  readonly maxTotalBytes?: number | undefined;
  /** The node majors this deployment can resolve. Unknown majors refuse typed. */
  readonly supportedNodes?: readonly string[] | undefined;
  readonly now?: (() => number) | undefined;
  readonly idPrefix?: string | undefined;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const DEFAULT_SUPPORTED_NODES = ["20", "22", "24"] as const;

export const logsRefOf = (logs: string): string =>
  `sha256:${createHash("sha256").update(logs).digest("hex")}`;

interface ActiveLease {
  readonly handle: LeaseHandle;
  readonly destroy: () => Effect.Effect<void, LeaseFailed>;
  readonly startedAt: number;
}

export interface SandboxLeaseService {
  /** Validate the spec, start the job on the selected substrate, return the handle. */
  lease(
    spec: ExecutionSpec,
  ): Effect.Effect<LeaseHandle, LeaseFailed | RuntimeUnsupported | ImagePullFailed>;
  /**
   * The TTL backstop: destroy every active lease started past its TTL that
   * nobody has waited on, and drop it — crash recovery for leaked leases.
   * The substrate's own auto-stop semantics are the second backstop.
   */
  reap(): Effect.Effect<{ readonly reaped: number }, never>;
  /** The active leases' handles — substrate ids stay private to the binding. */
  readonly active: ReadonlyMap<string, LeaseHandle>;
}

export function buildSandboxLease(
  binding: LeaseBinding,
  config: SandboxLeaseConfig = {},
): SandboxLeaseService {
  const ttlMs = config.ttlMs ?? DEFAULT_TTL_MS;
  const maxTotalBytes = config.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const supportedNodes = config.supportedNodes ?? DEFAULT_SUPPORTED_NODES;
  const nowMs = config.now ?? Date.now;
  const idPrefix = config.idPrefix ?? "lease";
  let counter = 0;
  const active = new Map<string, ActiveLease>();

  const validate = (spec: ExecutionSpec): Effect.Effect<void, LeaseFailed | RuntimeUnsupported> => {
    const totalBytes = spec.files.reduce(
      (sum, file) => sum + Math.floor((Buffer.byteLength(file.contentBase64, "base64") * 3) / 4),
      0,
    );
    if (totalBytes > maxTotalBytes) {
      return new LeaseFailed({
        reason: `spec input ${Math.round(totalBytes)} bytes exceeds the ${maxTotalBytes}-byte lease cap`,
      });
    }
    if (spec.size !== undefined && !LEASE_SIZES.includes(spec.size)) {
      return new LeaseFailed({ reason: `unknown size class ${String(spec.size)}` });
    }
    if (!supportedNodes.includes(spec.runtime.node)) {
      return new RuntimeUnsupported({
        runtime: `node ${spec.runtime.node}`,
        supported: supportedNodes.map((node) => `node ${node}`),
      });
    }
    return Effect.void;
  };

  return {
    get active(): ReadonlyMap<string, LeaseHandle> {
      return new Map([...active].map(([id, lease]) => [id, lease.handle]));
    },
    lease: (spec) =>
      Effect.gen(function* () {
        yield* validate(spec);
        counter += 1;
        const id = `${idPrefix}-${nowMs().toString(36)}-${counter.toString(36)}`;
        const runtime = yield* binding.start(spec, id);
        let logsRef: string | undefined;
        let result: LeaseResult | undefined;
        // Re-entrant wait: the first waiter runs the one-shot job, later
        // waiters join its Deferred — a second waitExit on the same machine
        // is a leak.
        type WaitError = LeaseFailed | LeaseTimeout | ImagePullFailed;
        let deferred: Deferred.Deferred<LeaseResult, WaitError> | undefined;
        let runnerStarted = false;
        const waitForExit: Effect.Effect<LeaseResult, WaitError> = Effect.gen(function* () {
          const outcome = yield* runtime.run(ttlMs).pipe(
            Effect.catchTags({
              LeaseTimeout: (error) =>
                Effect.gen(function* () {
                  yield* runtime.destroy().pipe(Effect.catch(() => Effect.void));
                  active.delete(id);
                  return yield* Effect.fail(
                    new LeaseTimeout({ leaseId: id, ttlMs: error.ttlMs ?? ttlMs }),
                  );
                }),
              ImagePullFailed: (error) =>
                Effect.gen(function* () {
                  yield* runtime.destroy().pipe(Effect.catch(() => Effect.void));
                  active.delete(id);
                  return yield* Effect.fail(
                    new ImagePullFailed({
                      leaseId: id,
                      reason: error.reason,
                    }),
                  );
                }),
            }),
          );
          logsRef = logsRefOf(outcome.logs);
          result = { exitCode: outcome.exitCode, logsRef };
          active.delete(id);
          return result;
        });
        const handle: LeaseHandle = {
          id,
          spec,
          logsRef: () => logsRef,
          result: () => result,
          status: (): Effect.Effect<LeaseState, LeaseFailed> => runtime.status(),
          logs: () => runtime.logs(),
          wait: () =>
            Effect.gen(function* () {
              if (result) return result;
              deferred ??= yield* Deferred.make<LeaseResult, WaitError>();
              if (runnerStarted) return yield* Deferred.await(deferred);
              runnerStarted = true;
              const exit = yield* Effect.exit(waitForExit);
              yield* Deferred.done(deferred, exit);
              return yield* Deferred.await(deferred);
            }),
        };
        active.set(id, {
          handle,
          destroy: () => {
            active.delete(id);
            return runtime.destroy();
          },
          startedAt: nowMs(),
        });
        return handle;
      }),
    reap: () =>
      Effect.gen(function* () {
        const cutoff = nowMs() - ttlMs;
        let reaped = 0;
        for (const [id, lease] of [...active]) {
          if (lease.startedAt > cutoff) continue;
          yield* lease.destroy().pipe(Effect.catch(() => Effect.void));
          active.delete(id);
          reaped += 1;
        }
        return { reaped };
      }),
  };
}

export class SandboxLease extends Context.Service<SandboxLease, SandboxLeaseService>()(
  "hosting/SandboxLease",
) {}

export const SandboxLeaseLive = (binding: LeaseBinding, config: SandboxLeaseConfig = {}) =>
  Layer.effect(SandboxLease, Effect.succeed(buildSandboxLease(binding, config)));
