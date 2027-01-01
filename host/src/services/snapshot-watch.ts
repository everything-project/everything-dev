import { Context, Deferred, Duration, Effect, Layer, MutableRef, Schedule } from "effect";
import { resolveRemoteVersion } from "everything-dev/deploy/version-manifest";
import { pointerDigest } from "everything-dev/digest";
import { compositionRefOfString, registryClientShape } from "everything-dev/registry";
import type { BosConfig, RuntimeConfig } from "everything-dev/types";
import { asDigest, fetchVerified } from "everything-dev/verify";
import { logger } from "../utils/logger";
import { ConfigService } from "./config";
import { InstanceReplacement } from "./instance-replacement";
import { RuntimeSnapshot } from "./runtime-snapshot";
import { SnapshotCoordinator } from "./snapshot-coordinator";
import {
  REPLACEMENT_COOLDOWN_MINUTES,
  REPLACEMENT_STALL_MINUTES,
  type ReplacementRecord,
  readReplacementRecords,
  recordReplacement,
  stalledAdoptionReplacementDue,
} from "./stalled-adoption-replacement";

export const DEFAULT_WATCH_INTERVAL_MS = 30_000;

/** Repeated adopt failures back off exponentially, capped — a deterministically
 * failing adopt must not flood the logs every tick. Reset on any clean/swapped tick. */
export const ADOPT_BACKOFF_CAP_MS = 5 * 60_000;

export const adoptBackoffMs = (intervalMs: number, failureStreak: number): number => {
  if (failureStreak <= 0) return intervalMs;
  return Math.min(intervalMs * 2 ** (failureStreak - 1), ADOPT_BACKOFF_CAP_MS);
};

const wakeSignal = MutableRef.make<Deferred.Deferred<void> | null>(null);

/**
 * The advisory wake (#1828): the watch loop parks its between-ticks Deferred
 * here; a kick completes it — interrupting the sleep only, never the tick's
 * verification. One process, one watch; the route surface reads this directly.
 */
export const notifySnapshotWatchWake = (): void => {
  const wake = wakeSignal.current;
  if (wake) void Deferred.doneUnsafe(wake, Effect.void);
};

/** Escalate once per failing streak — the watch itself never gives up. */
export const ADOPT_ESCALATION_FAILURES = 6;

export const adoptionEscalationDue = (failureStreak: number): boolean =>
  failureStreak === ADOPT_ESCALATION_FAILURES;

export const watchSchedule = (
  intervalMs: number,
): Schedule.Schedule<number, { outcome: WatchTickOutcome; failure?: TickFailure }> =>
  Schedule.fromStep(
    Effect.sync(() => {
      let consecutiveAdoptFailures = 0;
      return (_now: number, result: { outcome: WatchTickOutcome; failure?: TickFailure }) => {
        if (result.outcome === "swap-failed") {
          consecutiveAdoptFailures += 1;
          if (consecutiveAdoptFailures > 1) {
            const nextDelayS = adoptBackoffMs(intervalMs, consecutiveAdoptFailures) / 1000;
            logger.warn(
              `[SnapshotWatch] adopt still failing for ${result.failure?.digest ?? "…"} — next attempt in ${nextDelayS}s`,
            );
          }
        } else {
          consecutiveAdoptFailures = 0;
        }
        return Effect.succeed([
          consecutiveAdoptFailures,
          Duration.millis(adoptBackoffMs(intervalMs, consecutiveAdoptFailures)),
        ] as const);
      };
    }),
  );

/** Read BOS_SNAPSHOT_WATCH_INTERVAL_MS with the 30s default; 0 disables the
 * watch (a config-path boot's config is the truth — see the start stack). */
export function watchIntervalMs(): number {
  const raw = Number(process.env.BOS_SNAPSHOT_WATCH_INTERVAL_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_WATCH_INTERVAL_MS;
}

export type WatchTickOutcome =
  | "clean"
  | "swapped"
  | "held"
  | "swap-failed"
  | "pointer-unreachable"
  | "integrity-failed";

export interface TickFailure {
  digest?: string;
  message: string;
}

export interface AdoptLedger {
  failureStreak: number;
  streakDigest: string | undefined;
  streakSince: number | undefined;
  lastFailure:
    | {
        at: number;
        outcome: WatchTickOutcome;
        digest: string | undefined;
        message: string | undefined;
      }
    | undefined;
}

export const emptyAdoptLedger: AdoptLedger = {
  failureStreak: 0,
  streakDigest: undefined,
  streakSince: undefined,
  lastFailure: undefined,
};

export function recordTickOutcome(
  ledger: AdoptLedger,
  outcome: WatchTickOutcome,
  failure: TickFailure | undefined,
  at: number,
): AdoptLedger {
  const failing =
    outcome === "swap-failed" ||
    outcome === "pointer-unreachable" ||
    outcome === "integrity-failed";
  if (failing) {
    const digest =
      outcome === "swap-failed"
        ? failure?.digest
        : outcome === "pointer-unreachable"
          ? ledger.streakDigest
          : (failure?.message ?? ledger.streakDigest);
    const lastFailure = {
      at,
      outcome,
      digest: digest ?? ledger.lastFailure?.digest,
      message: failure?.message ?? ledger.lastFailure?.message,
    };
    const retargeted =
      digest !== undefined && ledger.streakDigest !== undefined && ledger.streakDigest !== digest;
    if (retargeted) {
      return { failureStreak: 1, streakDigest: digest, streakSince: at, lastFailure };
    }
    return {
      failureStreak: ledger.failureStreak + 1,
      streakDigest: digest ?? ledger.streakDigest,
      streakSince: ledger.streakSince ?? at,
      lastFailure,
    };
  }
  if (ledger.failureStreak === 0) return ledger;
  return { ...emptyAdoptLedger };
}

/**
 * The full cause chain of a watch-tick failure. A bare `Effect.tryPromise`
 * wraps its rejection in an `UnknownError` whose own message is the generic
 * "An error occurred in Effect.tryPromise" — the real cause lives one or
 * more `.cause` hops deeper. Walk the chain, dedupe adjacent repeats, and
 * join so a single greppable line carries the whole story.
 */
export const describeCauseChain = (cause: unknown): string => {
  const parts: string[] = [];
  let current: unknown = cause;
  for (let hops = 0; current != null && typeof current === "object" && hops < 6; hops += 1) {
    if (current instanceof Error && current.message) {
      const { message } = current;
      if (message !== parts[parts.length - 1]) parts.push(message);
    }
    current = (current as { cause?: unknown }).cause;
  }
  if (parts.length > 0) return parts.join(" → ");
  if (typeof cause === "string") return cause;
  try {
    return JSON.stringify(cause) ?? String(cause);
  } catch {
    return String(cause);
  }
};

export interface WatchTickDeps {
  snapshot: RuntimeSnapshot["Service"];
  adopt: (published: BosConfig) => Promise<{ status: string }>;
  fetchPointer: () => Promise<BosConfig | null>;
  verifyEntries: (config: RuntimeConfig) => Promise<void>;
  recordPointer: (published: BosConfig) => Effect.Effect<void>;
  lastSeen: string | undefined;
  logFailure?: (failure: TickFailure) => boolean;
}

/**
 * One watch tick: fetch the published pointer; a
 * digest change → the adopt transaction (derive → pre-warm → verify →
 * swap — the adopt's own SRI pass covers the entries it adopts). A held
 * adopt counts as seen — `lastSeen`
 * records the digest so the tick does not re-derive a generation the host
 * refuses to serve until restart. An adopt
 * failure logs and leaves `lastSeen` unchanged so the next tick retries.
 * On the unchanged-pointer path the current entries are SRI-verified each
 * tick; a verification failure there means the pinned bytes are wrong on the
 * serving side for an unchanged pointer — alert (the greppable
 * `[IntegrityMonitor] INTEGRITY FAILURE` string, kept for the regression
 * suite).
 */
export const runWatchTick = (
  deps: WatchTickDeps,
): Effect.Effect<{
  lastSeen: string | undefined;
  outcome: WatchTickOutcome;
  failure?: TickFailure;
}> =>
  Effect.gen(function* () {
    const state = yield* deps.snapshot.get;
    const config = state.config;

    const pointer = yield* Effect.tryPromise(() => deps.fetchPointer()).pipe(
      Effect.catch((cause) => {
        logger.warn(
          `[SnapshotWatch] pointer fetch failed: ${cause instanceof Error ? cause.message : cause}`,
        );
        return Effect.succeed(null);
      }),
    );
    if (!pointer) {
      return {
        lastSeen: deps.lastSeen,
        outcome: "pointer-unreachable",
        failure: { message: "the published pointer fetch failed (registry unreachable or empty)" },
      };
    }

    const digest = pointerDigest(pointer);
    if (digest !== deps.lastSeen) {
      let failure: TickFailure | undefined;
      const adoptStatus = yield* Effect.withSpan(
        Effect.tryPromise(() => deps.adopt(pointer)),
        "snapshot.watch.adopt",
        { attributes: { "bos.pointer.digest": digest } },
      ).pipe(
        Effect.match({
          onSuccess: (outcome) => {
            if (outcome.status === "swapped") {
              logger.info(`[SnapshotWatch] snapshot swapped to ${digest}`);
            } else if (outcome.status === "held") {
              logger.info(`[SnapshotWatch] adoption held — a restart adopts the generation whole`);
            }
            return outcome.status;
          },
          onFailure: (cause) => {
            const message = describeCauseChain(cause);
            failure = { digest, message };
            const repeat = deps.logFailure !== undefined && !deps.logFailure({ digest, message });
            if (!repeat) {
              logger.error(
                `[SnapshotWatch] adopt failed for ${digest} — retrying next tick:`,
                message,
              );
            }
            return undefined;
          },
        }),
      );
      if (adoptStatus !== undefined && adoptStatus !== "held") {
        yield* deps.recordPointer(pointer);
      }
      return {
        lastSeen: adoptStatus !== undefined ? digest : deps.lastSeen,
        outcome:
          adoptStatus === "held"
            ? "held"
            : adoptStatus === "swapped"
              ? "swapped"
              : adoptStatus !== undefined
                ? "clean"
                : "swap-failed",
        ...(failure ? { failure } : {}),
      };
    }

    const integrityMessage = yield* Effect.tryPromise(() => deps.verifyEntries(config)).pipe(
      Effect.catch((cause) => {
        const message = describeCauseChain(cause);
        logger.error(
          `[IntegrityMonitor] INTEGRITY FAILURE for ${config.account}/${config.domain ?? ""}:`,
          message,
        );
        return Effect.succeed(message);
      }),
    );
    if (typeof integrityMessage === "string") {
      return {
        lastSeen: deps.lastSeen,
        outcome: "integrity-failed",
        failure: { message: integrityMessage },
      };
    }
    return { lastSeen: deps.lastSeen, outcome: "clean" };
  });

interface VerifyTarget {
  key: string;
  url?: string;
  integrity?: string;
  extendsRef?: string;
}

/**
 * SRI-verify the live remotes against their derived pins (the monitor's old
 * job, ported): every production remote is pin-derived, so each target URL IS
 * the (hashed) entry — verified directly, no fixed-name resolution; an
 * extends-ref remote re-reads the PARENT config from FastKV and verifies
 * against the parent's latest pin — an upstream republish is noticed without
 * a restart (the parent's freshly-resolved `entryIntegrity` no longer matches
 * this snapshot's (older) entry bytes).
 */
export async function verifyCurrentEntries(config: RuntimeConfig): Promise<void> {
  const targets: Array<VerifyTarget> = [
    {
      key: "ui",
      url: config.ui.entryUrl ?? config.ui.url,
      integrity: config.ui.integrity,
    },
    ...(config.ui.ssrEntryUrl
      ? [
          {
            key: "ui-ssr",
            url: config.ui.ssrEntryUrl,
            integrity: config.ui.ssrIntegrity,
          },
        ]
      : []),
    ...(config.api?.url
      ? [
          {
            key: "api",
            url: config.api.entryUrl ?? config.api.url,
            integrity: config.api.integrity,
          },
        ]
      : []),
    ...(config.auth?.url
      ? [
          {
            key: "auth",
            url: config.auth.entryUrl ?? config.auth.url,
            integrity: config.auth.integrity,
            extendsRef: config.auth.extendsRef,
          },
        ]
      : []),
  ];
  for (const [key, plugin] of Object.entries(config.plugins ?? {})) {
    if (plugin?.url) {
      targets.push({
        key,
        url: plugin.entryUrl ?? plugin.url,
        integrity: plugin.integrity,
        extendsRef: plugin.extendsRef,
      });
    }
    if (plugin?.ui?.url) {
      targets.push({
        key: `${key}-ui`,
        url: plugin.ui.entryUrl ?? plugin.ui.url,
        integrity: plugin.ui.integrity,
        extendsRef: plugin.extendsRef,
      });
    }
  }

  for (const target of targets) {
    if (!target.url) continue;
    if (target.extendsRef) {
      const parentConfig = await registryClientShape.read<Record<string, unknown>>({
        kind: "runtimeConfig",
        ref: compositionRefOfString(target.extendsRef),
      });
      const parentRemote = getRemoteForExtends(parentConfig, target.key);
      const parentPin = getPinForExtends(parentConfig, target.key);
      if (parentPin) {
        // resolve the parent's pin to its (possibly newer) entry coordinates
        // and verify this snapshot's (older) entry bytes against them — an
        // upstream republish surfaces as an integrity failure
        const resolved = await resolveRemoteVersion({
          base: typeof parentRemote?.production === "string" ? parentRemote.production : "",
          digest: parentPin,
        });
        await fetchVerified({ url: target.url, expected: asDigest(resolved.entryIntegrity) });
      } else if (parentRemote && typeof parentRemote.integrity === "string") {
        await fetchVerified({ url: target.url, expected: asDigest(parentRemote.integrity) });
      }
      continue;
    }
    if (target.integrity) {
      await fetchVerified({ url: target.url, expected: asDigest(target.integrity) });
    }
  }
}

function getRemoteForExtends(
  config: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const targetPath =
    key === "ui"
      ? "app.ui"
      : key === "auth"
        ? "app.auth"
        : key.endsWith("-ui")
          ? `plugins.${key.slice(0, -3)}.ui`
          : `plugins.${key}`;

  const resolved = resolveConfigPath(config, targetPath);
  if (resolved || !key.endsWith("-ui") || key === "ui-ui") return resolved;
  return resolveConfigPath(config, "app.ui");
}

function resolveConfigPath(
  config: Record<string, unknown>,
  targetPath: string,
): Record<string, unknown> | undefined {
  let current: unknown = config;
  for (const part of targetPath.split(".")) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current && typeof current === "object" ? (current as Record<string, unknown>) : undefined;
}

function getPinForExtends(
  config: Record<string, unknown>,
  key: string,
): { manifest: string; integrity: string } | undefined {
  const remote = getRemoteForExtends(config, key);
  const pin = remote?.pin as { manifest?: unknown; integrity?: unknown } | undefined;
  if (
    pin &&
    typeof pin.manifest === "string" &&
    typeof pin.integrity === "string" &&
    pin.manifest &&
    pin.integrity
  ) {
    return { manifest: pin.manifest, integrity: pin.integrity };
  }
  return undefined;
}

/**
 * The supervised watch fiber — replaces the old
 * setInterval integrity monitor: a scope-owned loop polling the published
 * pointer + verifying the current entries. Production-only (dev has no
 * published pointer; the boot config is the truth there).
 */
export class SnapshotWatch extends Context.Service<
  SnapshotWatch,
  {
    readonly tick: Effect.Effect<{ lastSeen: string | undefined; outcome: WatchTickOutcome }>;
    readonly lastOutcome: WatchTickOutcome | undefined;
    readonly adoptLedger: AdoptLedger;
    readonly lastReplacement: ReplacementRecord | undefined;
  }
>()("host/SnapshotWatch") {
  static readonly layer = (intervalMs = watchIntervalMs()) =>
    Layer.effect(
      SnapshotWatch,
      Effect.gen(function* () {
        const snapshot = yield* RuntimeSnapshot;
        const coordinator = yield* SnapshotCoordinator;
        const config = yield* ConfigService;
        const replacement = yield* InstanceReplacement;
        const effectContext = yield* Effect.context();

        let lastSeen: string | undefined;
        let lastOutcome: WatchTickOutcome | undefined;
        let adoptLedger: AdoptLedger = { ...emptyAdoptLedger };
        let lastReplacementRecord: ReplacementRecord | undefined;
        const watchTarget = config.domain ? `bos://${config.account}/${config.domain}` : undefined;
        const tick = Effect.gen(function* () {
          const result = yield* runWatchTick({
            snapshot,
            adopt: (published) =>
              Effect.runPromiseWith(effectContext)(coordinator.adopt(published)),
            fetchPointer: () =>
              watchTarget
                ? registryClientShape
                    .readOrNull<BosConfig>({
                      kind: "runtimeConfig",
                      ref: compositionRefOfString(watchTarget),
                    })
                    .catch(() => null)
                : Promise.resolve(null),
            verifyEntries: (current) => verifyCurrentEntries(current),
            recordPointer: (published) =>
              snapshot.recordPointer(published as unknown as Record<string, unknown>),
            lastSeen,
            logFailure: (failure) =>
              !(
                adoptLedger.failureStreak > 0 &&
                adoptLedger.streakDigest === failure.digest &&
                adoptLedger.lastFailure?.message === failure.message
              ),
          });
          lastSeen = result.lastSeen;
          lastOutcome = result.outcome;
          adoptLedger = recordTickOutcome(adoptLedger, result.outcome, result.failure, Date.now());
          return result;
        });

        if (config.env !== "production") {
          logger.info(
            "[SnapshotWatch] disabled outside production (boot config is the truth in dev)",
          );
          return SnapshotWatch.of({
            tick,
            get lastOutcome() {
              return lastOutcome;
            },
            get adoptLedger() {
              return adoptLedger;
            },
            get lastReplacement() {
              return lastReplacementRecord;
            },
          });
        }

        if (intervalMs === 0) {
          logger.info(
            "[SnapshotWatch] disabled by BOS_SNAPSHOT_WATCH_INTERVAL_MS=0 (boot config is the truth)",
          );
          return SnapshotWatch.of({
            tick,
            get lastOutcome() {
              return lastOutcome;
            },
            get adoptLedger() {
              return adoptLedger;
            },
            get lastReplacement() {
              return lastReplacementRecord;
            },
          });
        }

        if (!watchTarget) {
          logger.error(
            "[SnapshotWatch] disabled — the boot config has no domain, so there is no published pointer to watch",
          );
          return SnapshotWatch.of({
            tick,
            get lastOutcome() {
              return lastOutcome;
            },
            get adoptLedger() {
              return adoptLedger;
            },
            get lastReplacement() {
              return lastReplacementRecord;
            },
          });
        }

        logger.info(`[SnapshotWatch] watching ${watchTarget} every ${intervalMs / 1000}s`);
        let replacements = yield* Effect.promise(() => readReplacementRecords());
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            const tickBody = Effect.gen(function* () {
              const { outcome, failure } = yield* tick;
              if (adoptionEscalationDue(adoptLedger.failureStreak)) {
                logger.error(
                  `[SnapshotWatch] ADOPTION STALLED — ${adoptLedger.failureStreak} consecutive ` +
                    `failed ticks for ${adoptLedger.streakDigest ?? "an unreadable pointer"} ` +
                    `(${adoptLedger.lastFailure?.outcome}: ${adoptLedger.lastFailure?.message ?? "no detail"}). ` +
                    `The previous generation keeps serving; watch.lastOutcome on /.well-known/version ` +
                    `carries the state. Investigate the adopt failures above, or restart the service ` +
                    `to re-adopt the boot generation whole.`,
                );
              }
              const verdict = stalledAdoptionReplacementDue({
                stallMinutes: REPLACEMENT_STALL_MINUTES,
                cooldownMinutes: REPLACEMENT_COOLDOWN_MINUTES,
                ledger: adoptLedger,
                now: Date.now(),
                replacements,
              });
              if (verdict.replace) {
                const record: ReplacementRecord = {
                  pointerDigest: verdict.digest,
                  at: Date.now(),
                  reason: verdict.reason,
                };
                const persisted = yield* Effect.tryPromise(() => recordReplacement(record)).pipe(
                  Effect.match({
                    onSuccess: (records) => {
                      replacements = records;
                      return true;
                    },
                    onFailure: (cause) => {
                      logger.error(
                        `[SnapshotWatch] the replacement-guard record for ${verdict.digest} could not be persisted — deferring the replacement (the cooldown must survive the restart): ${describeCauseChain(cause)}`,
                      );
                      return false;
                    },
                  }),
                );
                if (persisted) {
                  lastReplacementRecord = record;
                  const ageMin = Math.round(
                    (record.at - (adoptLedger.streakSince ?? record.at)) / 60_000,
                  );
                  logger.error(
                    `[SnapshotWatch] REPLACING INSTANCE — adoption of ${verdict.digest} has been ` +
                      `stalled for ${ageMin}m (${adoptLedger.failureStreak} consecutive failed ticks). ` +
                      `The published pointer is failing to adopt; this instance terminates itself so ` +
                      `the supervisor boots the published generation whole — a failed boot means the ` +
                      `pointer itself is bad (republish a good config).`,
                  );
                  yield* replacement.replace(verdict.reason);
                }
              }
              return { outcome, failure };
            });
            const waitBetween = Effect.gen(function* () {
              const wake = yield* Deferred.make<void>();
              MutableRef.set(wakeSignal, wake);
              const delayMs = adoptBackoffMs(intervalMs, adoptLedger.failureStreak);
              yield* Effect.race(
                Effect.sleep(`${delayMs} millis`),
                Deferred.await(wake).pipe(Effect.catch(() => Effect.void)),
              ).pipe(Effect.asVoid);
            });
            return yield* Effect.forever(
              Effect.gen(function* () {
                yield* tickBody;
                yield* waitBetween;
              }),
            );
          }),
        );
        return SnapshotWatch.of({
          tick,
          get lastOutcome() {
            return lastOutcome;
          },
          get adoptLedger() {
            return adoptLedger;
          },
          get lastReplacement() {
            return lastReplacementRecord;
          },
        });
      }),
    );
}
