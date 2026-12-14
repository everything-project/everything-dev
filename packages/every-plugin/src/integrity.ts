import { createHash } from "node:crypto";
import { Context, Data, Effect, Layer } from "effect";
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
