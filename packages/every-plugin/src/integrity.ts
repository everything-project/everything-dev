import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { Context, Data, Duration, Effect, Layer, Schedule } from "effect";
import { API_PLUGIN_MANIFEST_FILE, ApiPluginManifestSchema } from "./api-plugin-manifest";
import type { WorkspaceVersionManifest } from "./version-manifest";

const FETCH_TIMEOUT_MS = 30_000;

export type Digest = `sha384-${string}`;

export const asDigest = (sri: string): Digest => sri as Digest;

export const computeSri = (content: string | Uint8Array): Digest =>
  `sha384-${createHash("sha384").update(content).digest("base64")}`;

export class IntegrityMismatch extends Data.TaggedError("IntegrityMismatch")<{
  readonly url: string;
  readonly expected: string;
  readonly actual: string;
}> {}

export class ProvenanceUnknown extends Data.TaggedError("ProvenanceUnknown")<{
  readonly url: string;
  readonly cause: unknown;
  readonly status?: number;
}> {}

export type FetchAndCheckError = IntegrityMismatch | ProvenanceUnknown;

/**
 * Evaluate entry source text exactly the way MF's node loader would have
 * (`createScriptNode`): the wrapped-Function vm script, `runInThisContext`,
 * a require anchored at the entry URL for file/node schemes and the process
 * cwd otherwise, `__dirname`/`__filename` from the URL path. Callers hand in
 * bytes they verified against a pin, so the eval'd container is provably the
 * checked container (#1553) — MF never fetches the URL a second time.
 */
export const evalEntrySource = (
  source: string,
  remoteInfo: { entry: string; name: string; entryGlobalName?: string },
): unknown => {
  const urlObj = new URL(remoteInfo.entry);
  const filename = path.basename(urlObj.pathname);
  const urlDirname = urlObj.pathname.split("/").slice(0, -1).join("/");
  const script = new vm.Script(
    `(function(exports, module, require, __dirname, __filename) {${source}\n})`,
    { filename, importModuleDynamically: vm.constants?.USE_MAIN_CONTEXT_DEFAULT_LOADER },
  );
  const requireBase =
    urlObj.protocol === "file:" || urlObj.protocol === "node:"
      ? urlObj.href
      : path.join(process.cwd(), "__mf_require_base__.js");
  const scriptContext: {
    exports: Record<string, unknown>;
    module: { exports: Record<string, unknown> };
  } = {
    exports: {},
    module: { exports: {} },
  };
  script.runInThisContext()(
    scriptContext.exports,
    scriptContext.module,
    createRequire(requireBase),
    urlDirname,
    filename,
  );
  const globalName = remoteInfo.entryGlobalName || `__FEDERATION_${remoteInfo.name}:custom__`;
  const globalScope = globalThis as Record<string, unknown>;
  return globalScope[globalName] ?? scriptContext.module.exports;
};

export type PinnedVersion = { readonly base: string } & Pick<
  WorkspaceVersionManifest,
  "dir" | "files"
>;

export const pinnedFileUrl = (pin: PinnedVersion, path: string): string => {
  const root = pin.base.replace(/\/$/, "");
  return pin.dir ? `${root}/${pin.dir}/${path}` : `${root}/${path}`;
};

export const fetchAndCheck = (
  fetchImpl: (url: string) => Promise<Response>,
  url: string,
  expected: Digest,
): Effect.Effect<Uint8Array, FetchAndCheckError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetchImpl(url),
      catch: (cause) => new ProvenanceUnknown({ url, cause }),
    });
    if (!response.ok) {
      return yield* new ProvenanceUnknown({
        url,
        cause: response.statusText || `HTTP ${response.status}`,
        status: response.status,
      });
    }
    const bytes = new Uint8Array(
      yield* Effect.tryPromise({
        try: () => response.arrayBuffer(),
        catch: (cause) => new ProvenanceUnknown({ url, cause }),
      }),
    );
    const actual = computeSri(bytes);
    if (actual !== expected) {
      return yield* new IntegrityMismatch({ url, expected, actual });
    }
    return bytes;
  });

export interface PinnedFetchShape {
  readonly fetchVerified: (
    url: string,
    expected: Digest,
  ) => Effect.Effect<Uint8Array, FetchAndCheckError>;
}

export class PinnedFetch extends Context.Service<PinnedFetch, PinnedFetchShape>()(
  "every-plugin/integrity/PinnedFetch",
) {
  static layer(fetchImpl?: typeof fetch): Layer.Layer<PinnedFetch> {
    const fetchWithDeadline = (url: string) =>
      (fetchImpl ?? globalThis.fetch)(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    return Layer.succeed(
      PinnedFetch,
      PinnedFetch.of({
        fetchVerified: (url, expected) => fetchAndCheck(fetchWithDeadline, url, expected),
      }),
    );
  }
}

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

const isTransient = (error: FetchAndCheckError): boolean =>
  error._tag === "ProvenanceUnknown" &&
  (error.status === undefined ||
    error.status >= 500 ||
    error.status === 408 ||
    error.status === 429);

const retrySchedule = Schedule.exponential(RETRY_BASE_DELAY).pipe(
  Schedule.upTo({ duration: RETRY_MAX_DELAY, times: FETCH_RETRIES }),
  Schedule.jittered,
);

const toPinnedContractError = (path: string, error: FetchAndCheckError): PinnedContractError =>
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
  version: PinnedVersion,
): Effect.fn.Return<PinnedContract, PinnedContractError, PinnedFetch> {
  const pinnedFetch = yield* PinnedFetch;

  const readPinned = Effect.fn("loadPinnedContract.readPinned")(function* (path: string) {
    const integrity = version.files?.[path];
    if (!integrity) {
      return yield* new PinnedContractError({
        reason: "unpinned",
        path,
        message: `The version manifest pins no file at ${path}`,
      });
    }
    const bytes = yield* pinnedFetch
      .fetchVerified(pinnedFileUrl(version, path), asDigest(integrity))
      .pipe(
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
