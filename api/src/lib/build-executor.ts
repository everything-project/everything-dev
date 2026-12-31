import { createHash } from "node:crypto";
import { Effect } from "effect";
import type { SandboxLeaseConfig } from "everything-dev/hosting/lease";
import { SandboxLease, type SandboxLeaseService } from "everything-dev/hosting/lease";
import {
  type BuildExecutor,
  type BuildExecutorError,
  BuildFailed,
  type BuildJobRef,
  type BuildResult,
  type ReleaseNotResolvable,
} from "./build-orchestrator";
import {
  type ContentRef,
  SourceOfRecord,
  type SourceOfRecordService,
  SourceVerificationFailed,
  type VerifiedSourceSnapshot,
} from "./source-of-record";

/**
 * The job runner (ADR 0079 ticket 11) — the BuildExecutor that turns
 * BuildOrchestrator's stub real: take a verified snapshot (ticket 10) and a
 * release pin, lease a fleet machine (ticket 09), and produce the bundle-set
 * the publish pipeline would have — deterministically. Same inputs derive the
 * same `bundleSetRef` (idempotency is the derivation, not a cache); failures
 * surface as structured diagnostics attached to `BuildFailed`, because the
 * consumer is an agent loop and a build error it can't parse is a build it
 * can't fix.
 */

/** A structured compile diagnostic — file, message, remediation hint. */
export interface BuildDiagnostic {
  readonly file: string;
  readonly message: string;
  readonly remediation?: string | undefined;
}

/**
 * The content-addressed bundle-set ref: it derives from
 * `(ContentRef, ReleasePin)`, so identical inputs name identical outputs —
 * the alchemy resource property applied to compilation (ADR 0079 decision 4).
 * Byte-level determinism of the bundle set itself is the builder image's
 * guarantee; the ref derives at the seam either way.
 */
export const bundleSetRefOf = (source: string, release: string): string => {
  const digest = createHash("sha256")
    .update("bos-bundle-set:v1\n")
    .update(`${source}\n${release}\n`)
    .digest("hex");
  return `sha256:${digest}`;
};

/** The marker line the runner script emits on the lease's combined output. */
export const BUILD_RESULT_MARKER = "__BUILD_RESULT__";

export interface BuildOutcome {
  readonly ok: boolean;
  readonly bundleSetRef?: string | undefined;
  readonly sriManifests?: Readonly<Record<string, string>> | undefined;
  readonly diagnostics?: readonly BuildDiagnostic[] | undefined;
}

export const formatDiagnostic = (diagnostic: BuildDiagnostic): string =>
  `${diagnostic.file}: ${diagnostic.message}${diagnostic.remediation ? ` — ${diagnostic.remediation}` : ""}`;

/**
 * Parse the lease's combined output for the runner's result envelope. A
 * failure envelope (or a non-zero exit without one) yields structured
 * diagnostics; a missing or malformed envelope is itself a diagnostic —
 * nothing reaches the orchestrator as an unparseable log dump.
 */
export const parseBuildOutcome = (
  logs: string,
  exitCode: number,
): { outcome: BuildOutcome } | { diagnostics: readonly BuildDiagnostic[] } => {
  const markerLine = [...logs.split("\n")]
    .reverse()
    .find((line) => line.startsWith(`${BUILD_RESULT_MARKER}:`));
  if (!markerLine) {
    return {
      diagnostics: [
        {
          file: "(build runner)",
          message: `the runner emitted no ${BUILD_RESULT_MARKER} envelope (exit ${exitCode})`,
          remediation:
            "the builder image or job script is stale — re-run against the pinned manifest catalog",
        },
      ],
    };
  }
  try {
    const parsed = JSON.parse(markerLine.slice(`${BUILD_RESULT_MARKER}:`.length)) as BuildOutcome;
    if (parsed.ok && parsed.bundleSetRef && parsed.sriManifests) {
      return {
        outcome: {
          ok: true,
          bundleSetRef: parsed.bundleSetRef,
          sriManifests: parsed.sriManifests,
        },
      };
    }
    return { diagnostics: parsed.diagnostics ?? [] };
  } catch {
    return {
      diagnostics: [
        {
          file: "(build runner)",
          message: `the ${BUILD_RESULT_MARKER} envelope is not valid JSON`,
          remediation: "check the runner script's serialization of the result",
        },
      ],
    };
  }
};

export interface LeaseExecutorDeps {
  readonly sourceOfRecord: SourceOfRecordService;
  readonly lease: SandboxLeaseService;
  /**
   * Resolve the release pin to the runtime the manifest's catalog pins per
   * job (the builder image itself stays generic). Production wires the
   * release-manifest catalog resolver; tests inject a lookup.
   */
  readonly resolveRuntime: (release: string) => Effect.Effect<string, ReleaseNotResolvable>;
  readonly leaseConfig?: SandboxLeaseConfig | undefined;
}

export const DEFAULT_RUNTIME = "22";

/** The default release resolver: known releases run node 22 until the manifest-catalog resolver is wired. */
export const defaultResolveRuntime = (
  _release: string,
): Effect.Effect<string, ReleaseNotResolvable> => Effect.succeed(DEFAULT_RUNTIME);

const failWithDiagnostics = (
  diagnostics: readonly BuildDiagnostic[],
  exitCode: number,
): BuildFailed =>
  new BuildFailed({
    reason:
      diagnostics.length > 0
        ? `diagnostics: ${diagnostics.map(formatDiagnostic).join(" | ")}`
        : `the build exited ${exitCode} without diagnostics`,
    diagnostics,
  });

export const buildLeaseExecutor = (deps: LeaseExecutorDeps): BuildExecutor => {
  return (job: BuildJobRef): Effect.Effect<BuildResult, BuildExecutorError> =>
    Effect.gen(function* () {
      const [account, ...gatewayParts] = job.namespace.split("/");
      const gateway = gatewayParts.join("/");
      const node = yield* deps.resolveRuntime(job.release);

      const snapshot: VerifiedSourceSnapshot = yield* deps.sourceOfRecord
        .get({
          ref: job.source as ContentRef,
          account: account!,
          gateway,
        })
        .pipe(
          Effect.catchTags({
            SourceNotFound: (error) => Effect.fail(error),
            SourceVerificationFailed: (error) =>
              Effect.fail(
                new BuildFailed({
                  reason: `source verification failed for ${error.ref}: ${error.reason}`,
                }),
              ),
            SourceStoreError: () =>
              Effect.fail(new BuildFailed({ reason: "the source store is unavailable" })),
          }),
        );

      const handle = yield* deps.lease
        .lease({
          runtime: { node },
          files: [
            {
              path: "bos.app.ts",
              contentBase64: Buffer.from(snapshot.manifest.config).toString("base64"),
            },
            ...snapshot.files.map((file) => ({
              path: file.path,
              contentBase64: file.contentBase64,
            })),
          ],
          command: "pnpm run build && node scripts/emit-build-result.mjs",
          size: "medium",
        })
        .pipe(
          Effect.catchTags({
            RuntimeUnsupported: (error) =>
              Effect.fail(
                new BuildFailed({
                  reason: `runtime ${error.runtime} is unsupported — supported: ${error.supported.join(", ")}`,
                }),
              ),
            LeaseFailed: (error) =>
              Effect.fail(new BuildFailed({ reason: `lease start failed: ${error.reason}` })),
            ImagePullFailed: (error) =>
              Effect.fail(
                new BuildFailed({ reason: `the builder machine failed to start: ${error.reason}` }),
              ),
          }),
        );

      const result = yield* handle.wait().pipe(
        Effect.catchTags({
          LeaseTimeout: (error) =>
            Effect.fail(
              new BuildFailed({ reason: `the build outlived its lease ttl (${error.ttlMs}ms)` }),
            ),
          LeaseFailed: (error) =>
            Effect.fail(new BuildFailed({ reason: `the lease failed: ${error.reason}` })),
          ImagePullFailed: (error) =>
            Effect.fail(
              new BuildFailed({ reason: `the builder machine failed to start: ${error.reason}` }),
            ),
        }),
      );
      const logs = yield* handle.logs().pipe(
        Effect.catchTags({
          LeaseFailed: (error) =>
            Effect.fail(new BuildFailed({ reason: `log fetch failed: ${error.reason}` })),
        }),
      );

      const parsed = parseBuildOutcome(logs, result.exitCode);
      if ("diagnostics" in parsed) {
        return yield* failWithDiagnostics(parsed.diagnostics, result.exitCode);
      }
      return {
        bundleSetRef: parsed.outcome.bundleSetRef ?? bundleSetRefOf(job.source, job.release),
        sriManifests: parsed.outcome.sriManifests ?? {},
      };
    });
};

export interface LeaseBuildExecutorOptions {
  readonly resolveRuntime?:
    | ((release: string) => Effect.Effect<string, ReleaseNotResolvable>)
    | undefined;
  readonly leaseConfig?: SandboxLeaseConfig | undefined;
}

/**
 * The executor built from the api's own services — the swap for
 * `stubBuildExecutor` once a lease binding is in the context (the live fleet
 * binding rides the Fly pass, #1637). Until then BuildOrchestratorLive keeps
 * the stub; the state machine does not change.
 */
export const leaseBuildExecutor = (options: LeaseBuildExecutorOptions = {}) =>
  Effect.map(
    Effect.all([SourceOfRecord, SandboxLease] as const),
    ([source, lease]): BuildExecutor =>
      buildLeaseExecutor({
        sourceOfRecord: source,
        lease,
        resolveRuntime: options.resolveRuntime ?? defaultResolveRuntime,
        leaseConfig: options.leaseConfig,
      }),
  );
