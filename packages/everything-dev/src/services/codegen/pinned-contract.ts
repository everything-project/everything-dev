import { Data, Duration, Effect, Schedule } from "effect";
import {
  API_PLUGIN_MANIFEST_FILE,
  ApiPluginManifestSchema,
} from "every-plugin/api-plugin-manifest";
import type { ResolvedRemoteVersion } from "../deploy/version-manifest";
import { asDigest, Verifier, type VerifyError } from "../verify/engine";

const FETCH_RETRIES = 3;
const RETRY_BASE_DELAY = Duration.millis(500);
const RETRY_MAX_DELAY = Duration.seconds(5);

export class PinnedContractError extends Data.TaggedError("PinnedContractError")<{
  reason: "unpinned" | "fetch" | "integrity" | "format";
  path: string;
  message: string;
  status?: number;
  cause?: unknown;
}> {}

export interface PinnedContract {
  types: string;
  additionalExports: Array<{ path: string; exports: string[]; content: string }>;
}

const relativePath = (path: string): string => path.replace(/^\.\//, "");

const isTransient = (error: VerifyError): boolean =>
  error._tag === "ProvenanceUnknown" &&
  (error.status === undefined ||
    error.status >= 500 ||
    error.status === 408 ||
    error.status === 429);

const retrySchedule = Schedule.exponential(RETRY_BASE_DELAY).pipe(
  Schedule.upTo({ duration: RETRY_MAX_DELAY, times: FETCH_RETRIES }),
  Schedule.jittered,
);

const toPinnedContractError = (path: string, error: VerifyError): PinnedContractError =>
  error._tag === "ProvenanceUnknown"
    ? new PinnedContractError({
        reason: "fetch",
        path,
        status: error.status,
        message: `Failed to fetch ${error.url}${error.status === undefined ? "" : `: HTTP ${error.status}`}`,
        cause: error,
      })
    : new PinnedContractError({
        reason: "integrity",
        path,
        message: `${error.url} does not match its pinned integrity`,
        cause: error,
      });

export const loadPinnedContract = Effect.fn("loadPinnedContract")(function* (
  version: Pick<ResolvedRemoteVersion, "base" | "dir" | "files">,
): Effect.fn.Return<PinnedContract, PinnedContractError, Verifier> {
  const verifier = yield* Verifier;
  const root = version.base.replace(/\/$/, "");
  const dirBase = version.dir ? `${root}/${version.dir}` : root;

  const readPinned = Effect.fn("loadPinnedContract.readPinned")(function* (path: string) {
    const integrity = version.files?.[path];
    if (!integrity) {
      return yield* new PinnedContractError({
        reason: "unpinned",
        path,
        message: `The version manifest pins no file at ${path}`,
      });
    }
    const bytes = yield* verifier.fetchVerified(`${dirBase}/${path}`, asDigest(integrity)).pipe(
      Effect.retry({ schedule: retrySchedule, while: isTransient }),
      Effect.mapError((error) => toPinnedContractError(path, error)),
    );
    return new TextDecoder().decode(bytes);
  });

  const formatError = (cause?: unknown) =>
    new PinnedContractError({
      reason: "format",
      path: API_PLUGIN_MANIFEST_FILE,
      message: `${API_PLUGIN_MANIFEST_FILE} is not an every-plugin manifest with orpc contract types`,
      cause,
    });
  const manifestText = yield* readPinned(API_PLUGIN_MANIFEST_FILE);
  const parsed = yield* Effect.try({
    try: () => ApiPluginManifestSchema.parse(JSON.parse(manifestText)),
    catch: formatError,
  });
  if (!parsed.contract) return yield* formatError();
  const types = yield* readPinned(relativePath(parsed.contract.types.path));
  const additionalExports = yield* Effect.forEach(parsed.additionalExports ?? [], (entry) =>
    readPinned(relativePath(entry.path)).pipe(
      Effect.map((content) => ({
        path: relativePath(entry.path),
        exports: entry.exports,
        content,
      })),
    ),
  );
  return { types, additionalExports };
});
