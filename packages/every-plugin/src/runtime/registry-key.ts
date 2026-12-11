import { Data, Duration, Effect, Schedule } from "effect";
import { fastKvUrl } from "../registry/fastkv";
import {
  compositionRefOf,
  isRegistryKeyText,
  parseCompositionRef,
  parseRegistryKey,
} from "../registry/keys";
import { WorkspaceVersionManifestSchema } from "../version-manifest";

interface EntryRef {
  namespace: string;
  accountId: string;
  gatewayId: string;
  path: string[];
  target: string;
}

const FETCH_TIMEOUT_MS = 15_000;
const FETCH_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 250;
const MAX_EXTENDS_DEPTH = 8;

export class RegistryKeyError extends Data.TaggedError("RegistryKeyError")<{
  readonly registryKey: string;
  readonly reason: string;
  readonly cause?: unknown;
}> {
  override get message() {
    return `Registry key "${this.registryKey}": ${this.reason}`;
  }
}

const configUrl = ({ namespace, accountId, gatewayId, path }: EntryRef) =>
  fastKvUrl(
    { kind: "runtimeConfig", ref: compositionRefOf({ accountId, gatewayId }), path },
    "latest",
    namespace,
  );

const sri384 = (registryKey: string, bytes: ArrayBuffer) =>
  Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-384", bytes),
    catch: (cause) =>
      new RegistryKeyError({ registryKey, reason: "could not hash the version manifest", cause }),
  }).pipe(
    Effect.map((digest) => {
      let binary = "";
      for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
      return `sha384-${btoa(binary)}`;
    }),
  );

class FetchFailure extends Data.TaggedError("FetchFailure")<{
  readonly reason: string;
  readonly transient: boolean;
  readonly cause?: unknown;
}> {}

const isTransientStatus = (status: number) => status === 408 || status === 429 || status >= 500;

const fetchOk = (registryKey: string, url: string, fetchImpl: typeof fetch) =>
  Effect.tryPromise({
    try: () => fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }),
    catch: (cause) =>
      new FetchFailure({ reason: `could not reach ${url}`, transient: true, cause }),
  }).pipe(
    Effect.filterOrFail(
      (response) => response.ok,
      (response) =>
        new FetchFailure({
          reason: `${url} returned ${response.status}`,
          transient: isTransientStatus(response.status),
        }),
    ),
    Effect.retry({
      schedule: Schedule.exponential(Duration.millis(RETRY_BASE_DELAY_MS)),
      times: FETCH_RETRIES,
      while: (failure) => failure.transient,
    }),
    Effect.mapError(
      ({ reason, cause }) =>
        new RegistryKeyError({ registryKey, reason, ...(cause ? { cause } : {}) }),
    ),
  );

const readBody = <A>(registryKey: string, url: string, read: () => Promise<A>) =>
  Effect.tryPromise({
    try: read,
    catch: (cause) => new RegistryKeyError({ registryKey, reason: `could not read ${url}`, cause }),
  });

const parseJson = <T = unknown>(registryKey: string, url: string, text: string) =>
  Effect.try({
    try: () => JSON.parse(text) as T,
    catch: (cause) =>
      new RegistryKeyError({ registryKey, reason: `${url} is not valid JSON`, cause }),
  });

const parentOf = Effect.fn("parentOf")(function* (
  registryKey: string,
  ref: EntryRef,
  extendsField: unknown,
) {
  const extendsRef =
    extendsField && typeof extendsField === "object"
      ? ((extendsField as Record<string, unknown>).production ??
        Object.values(extendsField).find(Boolean))
      : extendsField;
  if (typeof extendsRef !== "string" || !extendsRef.startsWith("bos://")) {
    return yield* new RegistryKeyError({
      registryKey,
      reason: `${ref.target} pins no published version`,
    });
  }
  const parent = yield* Effect.try({
    try: () => parseCompositionRef(extendsRef),
    catch: (cause) =>
      new RegistryKeyError({ registryKey, reason: `bad extends ref ${extendsRef}`, cause }),
  });
  const target = extendsRef.split("#")[1] || ref.target;
  return {
    namespace: ref.namespace,
    accountId: parent.accountId,
    gatewayId: parent.gatewayId,
    path: parent.path,
    target,
  } satisfies EntryRef;
});

const readEntry = Effect.fn("readEntry")(function* (
  registryKey: string,
  ref: EntryRef,
  fetchImpl: typeof fetch,
) {
  const url = configUrl(ref);
  const response = yield* fetchOk(registryKey, url, fetchImpl);
  const text = yield* readBody(registryKey, url, () => response.text());
  const listing = yield* parseJson<{ entries?: Array<{ value?: unknown }> }>(
    registryKey,
    url,
    text,
  );
  const raw = listing.entries?.[0]?.value;
  if (raw == null) {
    return yield* new RegistryKeyError({
      registryKey,
      reason: `${ref.accountId} has published no config for ${ref.gatewayId} in ${ref.namespace}`,
    });
  }
  const config = typeof raw === "string" ? yield* parseJson(registryKey, url, raw) : raw;
  if (!config || typeof config !== "object") {
    return yield* new RegistryKeyError({
      registryKey,
      reason: `bos://${ref.accountId}/${ref.gatewayId} has a malformed config`,
    });
  }
  const dot = ref.target.indexOf(".");
  const section = ref.target.slice(0, dot);
  const id = ref.target.slice(dot + 1);
  const entry = (
    (config as Record<string, unknown>)[section] as Record<string, unknown> | undefined
  )?.[id];
  if (!entry || typeof entry !== "object") {
    return yield* new RegistryKeyError({
      registryKey,
      reason: `bos://${ref.accountId}/${ref.gatewayId} has no ${ref.target} entry`,
    });
  }
  return entry as Record<string, unknown>;
});

interface Pin {
  production: string;
  digest: { integrity: string; manifest: string };
}

const isPin = (pin: { production: unknown; digest: unknown }): pin is Pin => {
  const digest = pin.digest as Record<string, unknown> | null | undefined;
  return (
    typeof pin.production === "string" &&
    pin.production !== "" &&
    typeof digest?.manifest === "string" &&
    typeof digest.integrity === "string"
  );
};

export const resolveRegistryKey = Effect.fn("resolveRegistryKey")(function* (
  registryKey: string,
  fetchImpl: typeof fetch = fetch,
) {
  if (!isRegistryKeyText(registryKey)) {
    return yield* new RegistryKeyError({
      registryKey,
      reason: "not a <namespace>/<account>/<gateway>/<path> registry key",
    });
  }
  const { namespace, ref: compositionRef, path } = parseRegistryKey(registryKey);
  if (path.length !== 2 || path[0] !== "plugins") {
    return yield* new RegistryKeyError({
      registryKey,
      reason: "only plugin remotes (plugins/<id>) can be loaded",
    });
  }
  let ref: EntryRef = {
    namespace,
    ...parseCompositionRef(compositionRef),
    target: `plugins.${path[1]}`,
  };

  let entry = yield* readEntry(registryKey, ref, fetchImpl);
  const pin: { production?: unknown; digest?: unknown } = {};
  for (let depth = 0; ; depth++) {
    if (!("production" in pin) && "production" in entry) pin.production = entry.production;
    if (!("digest" in pin) && "digest" in entry) pin.digest = entry.digest;
    if (("production" in pin && "digest" in pin) || !entry.extends) break;
    if (depth >= MAX_EXTENDS_DEPTH) {
      return yield* new RegistryKeyError({
        registryKey,
        reason: `extends chain deeper than ${MAX_EXTENDS_DEPTH} (a loop?)`,
      });
    }
    ref = yield* parentOf(registryKey, ref, entry.extends);
    entry = yield* readEntry(registryKey, ref, fetchImpl);
  }
  const resolved = { production: pin.production, digest: pin.digest };
  if (!isPin(resolved)) {
    return yield* new RegistryKeyError({
      registryKey,
      reason: `plugins.${path[1]} pins no published version`,
    });
  }

  const base = resolved.production.replace(/\/$/, "");
  const digest = resolved.digest;
  const manifestUrl = `${base}/${digest.manifest.replace(/^\//, "")}`;
  const response = yield* fetchOk(registryKey, manifestUrl, fetchImpl);
  const bytes = yield* readBody(registryKey, manifestUrl, () => response.arrayBuffer());
  if ((yield* sri384(registryKey, bytes)) !== digest.integrity) {
    return yield* new RegistryKeyError({
      registryKey,
      reason: `version manifest ${manifestUrl} does not match the on-chain digest ${digest.integrity}`,
    });
  }
  const parsed = WorkspaceVersionManifestSchema.safeParse(
    yield* parseJson(registryKey, manifestUrl, new TextDecoder().decode(bytes)),
  );
  if (!parsed.success) {
    return yield* new RegistryKeyError({
      registryKey,
      reason: `version manifest ${manifestUrl} is malformed`,
      cause: parsed.error,
    });
  }
  const fileBase = parsed.data.dir ? `${base}/${parsed.data.dir}` : base;
  return `${fileBase}/${parsed.data.entry}`;
});
