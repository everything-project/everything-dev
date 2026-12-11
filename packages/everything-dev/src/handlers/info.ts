import { Effect } from "effect";
import type { InfoOptions, InfoResult } from "../contract";
import { WELL_KNOWN_VERSION_PATH } from "../contract-strings";
import { type ConvergenceVerdict, convergenceVerdict } from "../services/convergence/verdict";
import { type NetworkId, registryClientShape } from "../services/registry/client";
import { pointerDigest } from "../services/registry/digest";
import { compositionRefOf, parseCompositionRef } from "../services/registry/keys";
import type { BosConfig } from "../types";
import { formatUnknownError } from "../utils/errors";
import type { BosBuilder } from "./shared";

const PAGE_LIMIT = 200;
const CONFIG_KEY_PATTERN = /^apps\/([^/]+)\/([^/]+)\/bos\.config\.json$/;
const NETWORKS: readonly NetworkId[] = ["mainnet", "testnet"];

interface DiscoveredRuntime {
  accountId: string;
  gatewayId: string;
  config: BosConfig | null;
}

interface VersionWire {
  deploymentDigest?: unknown;
  bootId?: unknown;
  startedAt?: unknown;
  pointerDigest?: unknown;
  remotes?: unknown;
  restartRequired?: unknown;
  pendingRestart?: unknown;
  clientEvents?: unknown;
  note?: unknown;
  build?: unknown;
  watch?: unknown;
}

interface WatchWire {
  lastOutcome?: unknown;
  adopt?: { failureStreak?: unknown };
}

const normalizeDomain = (raw: string): string =>
  raw
    .replace(/^https?:\/\//i, "")
    .split("/")[0]!
    .toLowerCase();

const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const stringArrayOf = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null;

const digestMapOf = (value: unknown): Record<string, string> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : null;
};

const startedAtOf = (value: unknown): string | null => {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  return str(value);
};

const imageOf = (
  build: unknown,
): { frameworkVersion: string | null; ref: string | null; tags: string[] | null } => {
  if (!build || typeof build !== "object" || Array.isArray(build)) {
    return { frameworkVersion: null, ref: null, tags: null };
  }
  const record = build as { frameworkVersion?: unknown; image?: unknown };
  const image =
    record.image && typeof record.image === "object" && !Array.isArray(record.image)
      ? (record.image as { ref?: unknown; tags?: unknown })
      : {};
  return {
    frameworkVersion: str(record.frameworkVersion),
    ref: str(image.ref),
    tags: stringArrayOf(image.tags),
  };
};

const watchWireOf = (version: VersionWire | null): WatchWire | null =>
  version?.watch && typeof version.watch === "object" && !Array.isArray(version.watch)
    ? (version.watch as WatchWire)
    : null;

const numberOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const clientEventsOf = (version: VersionWire | null): InfoResult["clientEvents"] => {
  const raw = version?.clientEvents;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const total = numberOf(record.total);
  if (total === null) return null;
  return {
    total,
    overflow: numberOf(record.overflow) ?? 0,
    hydrateErrors: numberOf(record.hydrateErrors) ?? 0,
    composePayloadMalformed: numberOf(record.composePayloadMalformed) ?? 0,
    facadeFailures: numberOf(record.facadeFailures) ?? 0,
  };
};

const fatalStatuses: readonly InfoResult["status"][] = [
  "adopt-failing",
  "digest-mismatch",
  "pointer-unreadable",
  "client-events-degraded",
];

export const infoExitsNonzero = (status: InfoResult["status"]): boolean =>
  fatalStatuses.includes(status);

export const infoStatusOf = (verdict: ConvergenceVerdict): InfoResult["status"] => {
  switch (verdict.status) {
    case "healthy":
      return "lockstep";
    case "watch-unhealthy":
      return "adopt-failing";
    case "replacement-due":
      return "restart-pending";
    case "digest-mismatch":
      return "digest-mismatch";
    case "pointer-unreadable":
      return "pointer-unreadable";
    case "client-events-degraded":
      return "client-events-degraded";
  }
};

const configValueOf = (value: unknown): BosConfig | null => {
  let parsed: unknown = value;
  if (typeof value === "string" && value.length > 0) {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as BosConfig)
    : null;
};

const listPublishedRuntimes = async (network: NetworkId): Promise<DiscoveredRuntime[]> => {
  const byKey = new Map<string, DiscoveredRuntime>();
  let pageToken: string | null = null;
  do {
    const page = await registryClientShape.list({
      network,
      keyPrefix: "apps/",
      limit: PAGE_LIMIT,
      ...(pageToken ? { pageToken } : {}),
    });
    for (const entry of page.entries) {
      const match = CONFIG_KEY_PATTERN.exec(entry.key);
      if (!match?.[1] || !match[2] || byKey.has(entry.key)) continue;
      byKey.set(entry.key, {
        accountId: match[1],
        gatewayId: match[2],
        config: configValueOf(entry.value),
      });
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return [...byKey.values()].sort((a, b) => a.accountId.localeCompare(b.accountId));
};

const claimsDomain = (runtime: DiscoveredRuntime, domain: string): boolean =>
  str((runtime.config as { domain?: unknown } | null)?.domain)?.toLowerCase() === domain;

const selectRuntime = (
  candidates: DiscoveredRuntime[],
  domain: string,
): DiscoveredRuntime | null => {
  const claiming = candidates.filter((candidate) => claimsDomain(candidate, domain));
  if (claiming.length === 0) return null;
  const roots = claiming.filter((candidate) => {
    const extendsRef = str((candidate.config as { extends?: unknown } | null)?.extends);
    if (!extendsRef) return true;
    const { accountId, gatewayId } = parseCompositionRef(extendsRef);
    return !claiming.some(
      (other) => other.accountId === accountId && other.gatewayId === gatewayId,
    );
  });
  return roots[0] ?? claiming[0]!;
};

const fetchVersionPayload = async (url: string, timeoutMs: number): Promise<VersionWire | null> => {
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return (await response.json()) as VersionWire;
  } catch {
    return null;
  }
};

const probe = async (input: InfoOptions, domain: string): Promise<InfoResult> => {
  let scanned = 0;
  for (const network of NETWORKS) {
    const runtimes = await listPublishedRuntimes(network);
    const runtime = selectRuntime(runtimes, domain);
    if (runtime) return resolveAndProbe(input, domain, runtime);
    scanned = Math.max(scanned, runtimes.length);
  }
  throw new Error(
    scanned > 0
      ? `no published composition claims ${domain} (${scanned} published runtimes scanned)`
      : `no published runtime found for ${domain} (checked the mainnet and testnet discovery)`,
  );
};

const resolveAndProbe = async (
  input: InfoOptions,
  domain: string,
  runtime: DiscoveredRuntime,
): Promise<InfoResult> => {
  const ref = compositionRefOf({ accountId: runtime.accountId, gatewayId: runtime.gatewayId });
  const pointer = await registryClientShape.readOrNull<BosConfig>({ kind: "runtimeConfig", ref });
  const digest = pointer ? pointerDigest(pointer) : null;
  const versionUrl = `https://${domain}${WELL_KNOWN_VERSION_PATH}`;
  const version = await fetchVersionPayload(versionUrl, input.timeoutMs);
  const build = imageOf(version?.build);
  const watch = watchWireOf(version);
  const outcome = watch ? str(watch.lastOutcome) : null;
  const failureStreak = watch?.adopt ? numberOf(watch.adopt.failureStreak) : null;
  const clientEvents = clientEventsOf(version);
  const verdict = convergenceVerdict({
    publishedPointerDigest: digest,
    servedPointerDigest: str(version?.pointerDigest),
    watchLastOutcome: outcome,
    watchFailureStreak: failureStreak,
    restartRequired: stringArrayOf(version?.restartRequired) ?? [],
    pendingRestart: stringArrayOf(version?.pendingRestart) ?? [],
    clientEvents: clientEvents
      ? {
          hydrateErrors: clientEvents.hydrateErrors,
          composePayloadMalformed: clientEvents.composePayloadMalformed,
          facadeFailures: clientEvents.facadeFailures,
        }
      : null,
  });
  return {
    status: version ? infoStatusOf(verdict) : "unreachable",
    domain,
    account: runtime.accountId,
    gateway: runtime.gatewayId,
    release: str((pointer as { release?: unknown } | null)?.release),
    pointerDigest: digest,
    deploymentDigest: str(version?.deploymentDigest),
    servedPointerDigest: str(version?.pointerDigest),
    bootId: str(version?.bootId),
    startedAt: startedAtOf(version?.startedAt),
    frameworkVersion: build.frameworkVersion,
    imageRef: build.ref,
    imageTags: build.tags,
    remotes: digestMapOf(version?.remotes),
    restartRequired: stringArrayOf(version?.restartRequired),
    pendingRestart: stringArrayOf(version?.pendingRestart),
    clientEvents,
    lastOutcome: outcome,
    note: str(version?.note),
    versionUrl,
  };
};

const gatherInfo = async (input: InfoOptions): Promise<InfoResult> => {
  const domain = normalizeDomain(input.domain);
  try {
    return await probe(input, domain);
  } catch (error) {
    return { status: "error", domain, error: formatUnknownError(error) };
  }
};

export function registerInfo(builder: BosBuilder) {
  return {
    info: builder.info.effect(function* (_opts, input) {
      return yield* Effect.promise(() => gatherInfo(input));
    }),
  };
}
