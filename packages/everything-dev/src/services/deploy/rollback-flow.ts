import type { BosConfigInput, RuntimeConfig } from "../../types";
import {
  type ConfigHistoryEntry,
  fetchBosConfigFromFastKv,
  fetchConfigHistory,
  fetchRegistryKey,
} from "../registry/fastkv";
import { compositionRefOf, keyPathOf } from "../registry/keys";
import { getManifestKey, MANIFEST_TAG_REL_KEY, readManifestTag } from "../registry/pointer";
import { verifyBootPayload } from "../resolution/boot-check";
import type { PublishBridge, PublishInput, PublishOutcome } from "./publish/pipeline";
import { buildRollbackPayload, verifyRollbackSnapshot } from "./rollback";

/**
 * The shared rollback flow (ticket #422): the post-publish smoke failure
 * protocol and the `bos rollback` command stamp `rolledBackFrom` onto the
 * target snapshot and republish it verbatim (`exactPayload`) — one
 * implementation; the callers differ in how they pick and vet the target.
 */

interface RollbackSnapshotInput {
  account: string;
  domain: string;
  env: "production" | "staging";
  runtimeConfig: RuntimeConfig | null;
  configDir: string;
  registry?: string;
  network?: "mainnet" | "testnet";
  privateKey?: string;
  verbose?: boolean;
  dryRun?: boolean;
}

interface RollbackSnapshotOutcome {
  ok: boolean;
  registryUrl: string;
  txHash?: string;
  /** the caller passed dryRun — the snapshot was validated but not published */
  dryRun?: boolean;
  error?: string;
}

export async function fetchRollbackHistory(input: {
  account: string;
  domain: string;
  registry?: string;
  limit: number;
}): Promise<ConfigHistoryEntry[]> {
  return fetchConfigHistory({
    accountId: input.account,
    gatewayId: input.domain,
    registry: input.registry,
    limit: input.limit,
  });
}

/** The live config, or undefined when the registry read fails (an unknown
 * live state never blocks a rollback — the snapshot publish is idempotent). */
export async function fetchLiveConfig(input: {
  account: string;
  domain: string;
  registry?: string;
}): Promise<unknown> {
  try {
    return await fetchBosConfigFromFastKv<unknown>(
      `bos://${input.account}/${input.domain}`,
      input.registry,
    );
  } catch {
    return undefined;
  }
}

export function isSnapshotLive(targetValue: unknown, liveValue: unknown): boolean {
  return JSON.stringify(liveValue) === JSON.stringify(targetValue);
}

// KEEP: window and predicate move together — a rate-limited write (HTTP 429,
// the 2026-12-19 smoke rollback) retries the byte-identical republish.
const TRANSIENT_PUBLISH_FAILURE = /HTTP 429|Too Many Requests|HTTP 5\d\d/i;
const ROLLBACK_RETRY_DELAYS_MS: readonly number[] = [20_000, 45_000];

export const isTransientPublishFailure = (error: string | undefined): boolean =>
  typeof error === "string" && TRANSIENT_PUBLISH_FAILURE.test(error);

async function republishWithTransientRetry(
  attempt: () => Promise<PublishOutcome>,
  delays: readonly number[],
): Promise<PublishOutcome> {
  let result = await attempt();
  for (const delayMs of delays) {
    if (!(result.status === "error" && isTransientPublishFailure(result.error))) return result;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    result = await attempt();
  }
  return result;
}

/** Stamp + republish the target snapshot verbatim. Callers own verification:
 * the smoke protocol refuses unverified targets via
 * `rollbackToPreviousSnapshot`; the command runs its two-stage check and
 * passes `skipVerify` once it has vetted (or --force'd) the snapshot. */
export async function publishRollbackSnapshot(
  targetValue: unknown,
  input: RollbackSnapshotInput,
  publish: PublishBridge,
  opts?: {
    skipVerify?: boolean;
    restorePlatformPointer?: { key: string; value: string | null };
    manifestRecordRestores?: ReadonlyArray<{ key: string; value: string | null }>;
    /** Promote framing (ADR 0042): activate a recorded deployment
     * without the rollback branding — the payload republishes verbatim with
     * NO rolledBackFrom stamp (a promotion is not a rollback). */
    promote?: boolean;
    /** Test seam: the backoff between transient-failure retries. */
    retryDelaysMs?: readonly number[];
  },
): Promise<RollbackSnapshotOutcome> {
  if (!opts?.skipVerify) {
    const verification = await verifyRollbackSnapshot(targetValue as BosConfigInput);
    if (!verification.ok && verification.verifiable) {
      return {
        ok: false,
        registryUrl: "",
        error: "rollback refused — a pinned remote's bytes are gone or no longer match their SRI",
      };
    }
  }

  // The boot verdict is never skippable — skipVerify only stands down the
  // pin/byte verification (the rollback command vets bytes itself before
  // passing it), and no other vetting covers boot-ability.
  const bootCheck = await verifyBootPayload(
    targetValue,
    { account: input.account, gateway: input.domain },
    input.registry ? { registry: input.registry } : undefined,
  );
  if (!bootCheck.ok) {
    const detail = bootCheck.issues
      .map((issue) => `${issue.path ? `${issue.path}: ` : ""}${issue.message}`)
      .join("; ");
    const chainNote =
      bootCheck.chain.length > 0 ? ` (extends chain: ${bootCheck.chain.join(" -> ")})` : "";
    return {
      ok: false,
      registryUrl: "",
      error: `rollback refused — the target snapshot would not boot${chainNote}: ${detail}`,
    };
  }

  // Stamp the raw snapshot verbatim — the historical parse here was both a
  // crash (host-less child snapshots have no app.host) and lossy (Zod's strip
  // mode dropped unknown keys); a rollback's value is byte-faithful
  // republication. Promote skips the brand: activating a recorded deployment
  // is not a rollback (ADR 0042).
  const payload = opts?.promote
    ? (targetValue as BosConfigInput)
    : buildRollbackPayload(targetValue as BosConfigInput, new Date().toISOString());
  const result = await republishWithTransientRetry(
    () =>
      publish({
        // The snapshot rides `bosConfig` verbatim; the payload travels cast-free
        // via `exactPayloadConfig`.
        bosConfig: payload as unknown as PublishInput["bosConfig"],
        exactPayloadConfig: payload,
        runtimeConfig: input.runtimeConfig,
        configDir: input.configDir,
        env: input.env,
        build: false,
        dryRun: input.dryRun ?? false,
        verbose: input.verbose ?? false,
        packages: "all",
        network: input.network,
        privateKey: input.privateKey,
        registry: input.registry,
        exactPayload: true,
        ...(opts?.restorePlatformPointer
          ? { restorePlatformPointer: opts.restorePlatformPointer }
          : {}),
        ...(opts?.manifestRecordRestores && opts.manifestRecordRestores.length > 0
          ? { manifestRecordRestores: opts.manifestRecordRestores }
          : {}),
      }),
    opts?.retryDelaysMs ?? ROLLBACK_RETRY_DELAYS_MS,
  );
  if (result.status === "dry-run") {
    return { ok: true, registryUrl: result.registryUrl, dryRun: true };
  }
  if (result.status === "error") {
    return {
      ok: false,
      registryUrl: result.registryUrl,
      error: `rollback publish failed: ${result.error ?? result.status}`,
    };
  }
  return { ok: true, registryUrl: result.registryUrl, txHash: result.txHash };
}

/** The platform-pointer restore for a rollback (#573): the pointer's newest
 * history entry before the live one is the pre-release manifest — the same
 * "previous entry" logic the config rollback uses. When no entry precedes
 * the live one, the pre-release state had no pointer, so the restore is the
 * FastKV null tombstone (#1031) — only for callers that own the deletion
 * (the smoke flow); the commands stay restore-only. History tombstones are
 * skipped. Best-effort: a failed lookup returns undefined and the drift
 * alarm catches any residue (#571). */
export async function resolvePointerRestore(
  account: string,
  domain: string,
  registry?: string,
  opts?: { allowDelete?: boolean },
): Promise<{ key: string; value: string | null } | undefined> {
  try {
    const pointerHistory = await fetchConfigHistory({
      accountId: account,
      gatewayId: domain,
      registry,
      limit: 5,
      keyPath: MANIFEST_TAG_REL_KEY,
    });
    const previousPointer = pointerHistory.slice(1).find((entry) => entry.value !== null);
    if (previousPointer) {
      return {
        key: getManifestKey(account, domain),
        value: JSON.stringify(previousPointer.value),
      };
    }
    if (pointerHistory[0] && opts?.allowDelete) {
      return { key: getManifestKey(account, domain), value: null };
    }
    return undefined;
  } catch {
    console.warn("  platform pointer restore unavailable — the drift alarm will catch any residue");
    return undefined;
  }
}

function safeParsePointerValue(value: string | null): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/** The manifest-record inversion for a smoke-failed release (#1031): tombstone
 * the failed release's record and — when a prior pointer is restored — restore
 * that record's pre-trail bytes; already-served records are never touched. */
async function resolveManifestRecordRestores(
  account: string,
  domain: string,
  registry?: string,
  opts?: { restoredPointerValue?: unknown },
): Promise<Array<{ key: string; value: string | null }>> {
  try {
    const tag = await readManifestTag<Record<string, unknown>>(account, domain, registry);
    const digest = typeof tag?.manifestRecord === "string" ? tag.manifestRecord : null;
    if (!digest) return [];
    const restored = opts?.restoredPointerValue;
    const priorDigest =
      restored && typeof restored === "object"
        ? typeof (restored as Record<string, unknown>).manifestRecord === "string"
          ? ((restored as Record<string, unknown>).manifestRecord as string)
          : null
        : null;
    if (priorDigest === digest) return [];

    const ref = compositionRefOf({ accountId: account, gatewayId: domain });
    const tombstone = { key: keyPathOf({ kind: "manifestRecord", ref, digest }), value: null };
    if (!priorDigest) return [tombstone];
    const priorKey = keyPathOf({ kind: "manifestRecord", ref, digest: priorDigest });
    const history = await fetchConfigHistory({
      accountId: account,
      gatewayId: domain,
      registry,
      limit: 20,
      keyPath: `manifests/${priorDigest}.json`,
    });
    const original = history.find(
      (entry) =>
        entry.value !== null &&
        typeof entry.value === "object" &&
        (entry.value as Record<string, unknown>).supersededBy === undefined,
    );
    if (!original) return [tombstone];
    return [tombstone, { key: priorKey, value: JSON.stringify(original.value) }];
  } catch {
    console.warn("  manifest-record cleanup unavailable — the drift alarm will catch any residue");
    return [];
  }
}

/** The post-publish smoke failure protocol (ADR 0021): roll the registry
 * config back to the previous snapshot — a red boot gate must never leave a
 * new config live against an old image. #573: the platform pointer rolls
 * back in the same atomic write. */
export async function rollbackToPreviousSnapshot(
  input: RollbackSnapshotInput,
  publish: PublishBridge,
): Promise<{
  ok: boolean;
  txHash?: string;
  blockHeight?: string;
  registryUrl: string;
  error?: string;
}> {
  let history: ConfigHistoryEntry[];
  try {
    history = await fetchRollbackHistory({
      account: input.account,
      domain: input.domain,
      registry: input.registry,
      limit: 20,
    });
  } catch (error) {
    return {
      ok: false,
      registryUrl: "",
      error: `fetching publish history failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  // #1031: nothing precedes the failed release — republish it stamped
  // `rolledBackFrom` (defeats the identical-config skip) and let the pointer
  // tombstone ride the same write. The config stays (the next publish
  // overwrites it); the classifier reads the absent pointer as first state.
  const previous = history[1];
  if (!history[0]) {
    return {
      ok: false,
      registryUrl: "",
      error: "no previous snapshot in the publish history — nothing to roll back to",
    };
  }
  const target = previous ?? history[0]!;

  const restorePlatformPointer = await resolvePointerRestore(
    input.account,
    input.domain,
    input.registry,
    { allowDelete: true },
  );
  const manifestRecordRestores = await resolveManifestRecordRestores(
    input.account,
    input.domain,
    input.registry,
    {
      restoredPointerValue: restorePlatformPointer
        ? safeParsePointerValue(restorePlatformPointer.value)
        : undefined,
    },
  );

  const result = await publishRollbackSnapshot(target.value, input, publish, {
    restorePlatformPointer,
    manifestRecordRestores,
  });
  if (result.ok) {
    return {
      ok: true,
      blockHeight: String(target.blockHeight),
      registryUrl: result.registryUrl,
      txHash: result.txHash,
    };
  }
  return result;
}
