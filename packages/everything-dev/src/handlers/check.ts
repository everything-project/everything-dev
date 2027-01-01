import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { MISSING_CONFIG_MESSAGE, readAuthoredConfigInput } from "../config";
import type { CheckGateResult, CheckOptions, CheckResult } from "../contract";
import { ManifestRefresh, ManifestRefreshError } from "../services/codegen/manifest-refresh";
import {
  federatedCompatChecker,
  manifestCompatChecker,
  routesParityChecker,
} from "../services/composition/checkers";
import {
  type CompositionChecker,
  type CompositionVerdict,
  checkComposition,
  declareChecker,
} from "../services/composition/verdict";
import { applyRuntimeIdentity } from "../services/deploy/identity";
import { verifyReleaseFreshness } from "../services/deploy/verify";
import { devUiCoherenceChecks, devVersionConflictChecks } from "../services/dev/coherence";
import { compositionArtifacts } from "../services/diagnostics/artifacts";
import { routesGate } from "../services/diagnostics/routes-gate";
import {
  checkConsumerUiCapabilities,
  checkFederationCompat,
  checkUiCapabilities,
  checkUiCompositionCompat,
} from "../services/federation/service";
import { readInstalledFrameworkVersion } from "../services/framework-version";
import { checkCompositionLock } from "../services/lockfile/freeze";
import { NodeIoLayer } from "../services/platform/node-io";
import { ResolutionSessionService } from "../services/resolution/session";
import { verifyChain } from "../services/verify/chain";
import { readWorkspaceCatalog } from "../services/workspace/catalog";
import { installWorkspace } from "../services/workspace/install";
import { typecheckWorkspaces } from "../services/workspace/typecheck";
import type { BosConfig, BosConfigInput } from "../types";
import type { BosBuilder } from "./shared";

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export function registerCheck(builder: BosBuilder) {
  return {
    check: builder.check.effect(function* (_opts, input: CheckOptions) {
      const session = yield* ResolutionSessionService;
      if (!session?.config) {
        return {
          status: "error" as const,
          gates: [],
          error: MISSING_CONFIG_MESSAGE,
        } satisfies CheckResult;
      }
      const config = session.config;
      const root = session.root;
      const wanted = input.leg && input.leg.length > 0 ? new Set(input.leg) : null;
      const run = (leg: CheckGateResult["gate"]): boolean => wanted === null || wanted.has(leg);
      const notices: string[] = [];

      const gates = yield* Effect.promise(async (): Promise<CheckGateResult[]> => {
        const results: CheckGateResult[] = [];

        if (run("install")) {
          results.push(
            await Effect.runPromise(
              Effect.provide(installWorkspace({ configDir: root, mode: "check" }), NodeIoLayer),
            )
              .then(
                (result): CheckGateResult => ({
                  gate: "install",
                  status: result.drift.length > 0 ? "red" : "ok",
                  ...(result.drift.length > 0
                    ? { detail: result.drift.map((entry) => `${entry.surface}: ${entry.detail}`) }
                    : {}),
                }),
              )
              .catch(
                (cause): CheckGateResult => ({
                  gate: "install",
                  status: "error",
                  detail: [messageOf(cause)],
                }),
              ),
          );
        }

        if (run("lock")) {
          const identity = applyRuntimeIdentity(session);
          if ("error" in identity) {
            results.push({ gate: "lock", status: "red", detail: [identity.error] });
          } else {
            const derivedDomain = (identity.config as { domain: string }).domain;
            results.push(
              await checkCompositionLock(
                { ...config, domain: derivedDomain } as BosConfig & { domain: string },
                session.chain,
                root,
              )
                .then(
                  (result): CheckGateResult => ({
                    gate: "lock",
                    status: result.status === "drift" ? "red" : "ok",
                    ...(result.drift.length > 0 ? { detail: result.drift } : {}),
                  }),
                )
                .catch(
                  (cause): CheckGateResult => ({
                    gate: "lock",
                    status: "error",
                    detail: [messageOf(cause)],
                  }),
                ),
            );
          }
        }

        // The manifest leg: ManifestRefresh + release compat. Image mode (no
        // authored config on disk): the session's resolved published pointer
        // stands in for the gates that verify served reality; freshness is N/A.
        let authored: BosConfig | null = null;
        const authoredOnDisk = await readAuthoredConfigInput()
          .then((value) => value as BosConfig | null)
          .catch(() => null);
        const sessionConfig = authoredOnDisk ? null : (config as unknown as BosConfig);
        authored = authoredOnDisk ?? sessionConfig;
        if (run("manifest")) {
          if (!authored) {
            results.push({
              gate: "manifest",
              status: "red",
              detail: ["no authored config to resolve the release manifest against"],
            });
          } else {
            const detail: string[] = [];
            let red = false;
            await Effect.runPromise(
              ManifestRefresh.use((svc) => svc.refresh({ projectDir: root })).pipe(
                Effect.provide(ManifestRefresh.layer),
              ),
            ).catch((cause) => {
              red = true;
              detail.push(
                cause instanceof ManifestRefreshError
                  ? `${cause.stage}: ${cause.detail}`
                  : `manifest refresh failed: ${messageOf(cause)}`,
              );
            });
            if (!red) {
              const manifestServiceManifest = await import("../services/platform/manifest");
              const resolved = await manifestServiceManifest
                .resolvePlatformManifest({
                  configDir: root,
                  localConfig: authored as unknown as Record<string, unknown>,
                  platformVersion: readInstalledFrameworkVersion(root, "everything-dev"),
                })
                .catch(() => null);
              if (!resolved) {
                detail.push("no release manifest resolves — compat gate not applicable");
              } else {
                const violations = manifestServiceManifest.checkPlatformCompat
                  ? manifestServiceManifest.checkPlatformCompat(resolved.manifest, {
                      platformVersion: readInstalledFrameworkVersion(root, "everything-dev"),
                      catalog: readWorkspaceCatalog(root),
                    })
                  : [];
                for (const violation of violations) {
                  detail.push(`${violation.kind}: ${violation.message}`);
                }
                red = violations.length > 0;
              }
            }
            results.push({
              gate: "manifest",
              status: red ? "red" : "ok",
              ...(detail.length > 0 ? { detail } : {}),
            });
          }
        }

        if (run("composition")) {
          if (!authored) {
            authored = await readAuthoredConfigInput()
              .then((value) => value as BosConfig | null)
              .catch(() => null);
          }
          if (!authored) {
            results.push({
              gate: "composition",
              status: "red",
              detail: ["no authored config to check the federation composition against"],
            });
          } else {
            results.push(
              await (async (): Promise<CheckGateResult> => {
                const report = await checkFederationCompat(authored as BosConfig, {
                  timeoutMs: input.timeoutMs,
                });
                const ui = await checkUiCompositionCompat(authored as BosConfig, {
                  timeoutMs: input.timeoutMs,
                });
                const capabilities = await checkUiCapabilities(authored as BosConfig, {
                  timeoutMs: input.timeoutMs,
                });
                const consumerCapabilities = checkConsumerUiCapabilities(
                  root,
                  authored as BosConfig,
                );
                const detail: string[] = [];
                if (!report.hostReachable) detail.push(report.hostReason ?? "host unreachable");
                for (const remote of report.remotes) {
                  if (!remote.ok) {
                    detail.push(`${remote.role} ${remote.url}: ${remote.reason ?? "incompatible"}`);
                  }
                }
                for (const remote of ui.remotes) {
                  if (!remote.ok)
                    detail.push(
                      `ui ${remote.url}: ${remote.reason ?? "singleton version conflict"}`,
                    );
                }
                const ok =
                  report.ok &&
                  ui.ok &&
                  (capabilities?.ok ?? true) &&
                  (consumerCapabilities?.ok ?? true);
                return {
                  gate: "composition",
                  status: ok ? "ok" : "red",
                  ...(detail.length > 0 ? { detail } : {}),
                };
              })().catch(
                (cause): CheckGateResult => ({
                  gate: "composition",
                  status: "error",
                  detail: [messageOf(cause)],
                }),
              ),
            );
          }
        }

        if (run("pins")) {
          results.push(
            await (async (): Promise<CheckGateResult> => {
              const authored = await readAuthoredConfigInput()
                .then((value) => value as BosConfig | null)
                .catch(() => null);
              if (!authored) {
                // Image mode: walk the published pointer's chain; freshness is N/A.
                const chain = await verifyChain({
                  config: config as unknown as BosConfigInput,
                  depth: input.depth ?? "pointer",
                });
                const detail = chain.remotes
                  .filter((remote) => remote.manifestOk !== true)
                  .map(
                    (remote) =>
                      `${remote.remote}: ${remote.manifestReason ?? "manifest incompatible"}`,
                  );
                const red = !chain.ok || detail.length > 0;
                return {
                  gate: "pins",
                  status: red ? "red" : "ok",
                  ...(red
                    ? { detail: [...detail, "the published pins do not resolve (rot)"] }
                    : {}),
                };
              }
              const lockPath = join(root, "bos.lock.json");
              if (!existsSync(lockPath)) {
                return {
                  gate: "pins",
                  status: "ok",
                  detail: ["nothing published yet — pin verification activates on first deploy"],
                };
              }
              const coherence: CompositionChecker[] = session.runtime
                ? [
                    declareChecker(
                      "declared-version-coherence",
                      "boot",
                      Effect.sync(() => [
                        ...devUiCoherenceChecks(session.runtime as never),
                        ...devVersionConflictChecks(session.runtime as never),
                      ]),
                    ),
                  ]
                : [];
              const authoredConfig: BosConfigInput = authored as unknown as BosConfigInput;
              const chain = await verifyChain({
                config: authoredConfig,
                depth: input.depth ?? "pointer",
              });
              const freshness = await verifyReleaseFreshness({ config: authoredConfig });
              const composition = (await Effect.runPromise(
                checkComposition("audit", [
                  ...coherence,
                  manifestCompatChecker({ authored, configDir: root }),
                  routesParityChecker(root),
                  federatedCompatChecker({ authored }),
                ]),
              )) as CompositionVerdict;
              const violated = composition.checks.filter((check) => check.verdict === "violated");
              const rot = !chain.ok;
              const behind = freshness?.behind === true;
              const detail = [
                ...violated.map(
                  (check) =>
                    `${check.requirement}: ${check.remediation ?? check.expected ?? check.verdict}`,
                ),
                ...(rot ? ["the published pins no longer match this chain (rot)"] : []),
                ...(behind ? ["this checkout is behind the published release"] : []),
              ];
              const detailRemoteFailures = chain.remotes.filter(
                (remote) => remote.manifestOk !== true,
              );
              detail.push(
                ...detailRemoteFailures.map(
                  (remote) =>
                    `${remote.remote}: ${remote.manifestReason ?? "manifest incompatible"}`,
                ),
              );
              const red = rot || behind || violated.length > 0 || detailRemoteFailures.length > 0;
              return {
                gate: "pins",
                status: red ? "red" : "ok",
                ...(detail.length > 0 ? { detail } : {}),
              };
            })().catch(
              (cause): CheckGateResult => ({
                gate: "pins",
                status: "error",
                detail: [messageOf(cause)],
              }),
            ),
          );
        }

        if (run("routes")) {
          const verdict = routesGate(root, compositionArtifacts(root));
          if (verdict) {
            results.push({
              gate: "routes",
              status: verdict.red ? "red" : "ok",
              ...(verdict.detail.length > 0 ? { detail: [...verdict.detail] } : {}),
            });
          }
        }

        if (run("types")) {
          results.push(
            await typecheckWorkspaces({ projectDir: root, packages: "all", capture: true })
              .then((run): CheckGateResult => {
                const failures = run.results.filter((entry) => !entry.passed);
                return {
                  gate: "types",
                  status: failures.length === 0 ? "ok" : "red",
                  ...(failures.length > 0
                    ? {
                        detail: failures.map(
                          (entry) => `${entry.workspace}: ${entry.error ?? "typecheck failed"}`,
                        ),
                      }
                    : {}),
                };
              })
              .catch(
                (cause): CheckGateResult => ({
                  gate: "types",
                  status: "error",
                  detail: [messageOf(cause)],
                }),
              ),
          );
        }

        return results;
      });

      const red = gates.some((gate) => gate.status !== "ok");
      return {
        status: red ? ("red" as const) : ("ok" as const),
        gates,
        ...(notices.length > 0 ? { notices } : {}),
      } satisfies CheckResult;
    }),
  };
}

/** The published pointer for this checkout, when one exists. */
async function _resolvePublishedPointer(
  root: string,
): Promise<{ account: string; domain: string } | null> {
  const lockPath = join(root, "bos.lock.json");
  if (!existsSync(lockPath)) return null;
  try {
    const { readLockfileIfExists } = await import("../services/lockfile/schema");
    const lock = await readLockfileIfExists(root);
    if (!lock) return null;
    const ref = (lock as { compositionRef?: string }).compositionRef ?? "";
    const match = ref.match(/^bos:\/\/([^/]+)\/(.+)$/);
    if (!match?.[1] || !match[2]) return null;
    return { account: match[1], domain: match[2] };
  } catch {
    return null;
  }
}
