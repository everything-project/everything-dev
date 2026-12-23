import { readFileSync } from "node:fs";
import path from "node:path";
import {
  describeConflict,
  findVersionConflicts,
  firstUiVersionMismatch,
  type OriginVersions,
  resolvedUiSharedVersions,
} from "every-plugin/shared-deps-spec";
import type { RuntimeConfig } from "../../types";
import type { RequirementCheck } from "../composition/verdict";

interface DevUiCoherenceOptions {
  resolveVersions?: (workspaceRoot: string) => Record<string, string>;
}

const uiPackageName = (uiLocalPath: string, fallback: string): string => {
  try {
    const pkg = JSON.parse(readFileSync(path.join(uiLocalPath, "package.json"), "utf8")) as {
      name?: string;
    };
    if (pkg.name) return pkg.name;
  } catch {}
  return fallback;
};

const servingUiSingletonVersions = (
  ui: RuntimeConfig["ui"],
  resolveVersions: (workspaceRoot: string) => Record<string, string>,
): Record<string, string> | null => {
  if (ui.sharedVersions) return ui.sharedVersions;
  if (ui.source === "local" && ui.localPath) return resolveVersions(ui.localPath);
  return null;
};

/**
 * The declared-version coherence checks (the requirement behind the dev
 * boot gate's refusal): every local plugin ui resolves the shared singletons
 * the serving core ui embeds, and the local origins agree with each other.
 * Two relations, one requirement row: plugin-vs-serving is expected/actual
 * (mismatch), plugin-vs-plugin is pairwise (conflict). Findings are data —
 * the boot gate renders the detail strings, the walker carries the records.
 */
export const devUiCoherenceChecks = (
  runtimeConfig: RuntimeConfig,
  options: DevUiCoherenceOptions = {},
): RequirementCheck[] => {
  const resolveVersions = options.resolveVersions ?? resolvedUiSharedVersions;
  let serving: Record<string, string> | null;
  try {
    serving = servingUiSingletonVersions(runtimeConfig.ui, resolveVersions);
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return [
      {
        requirement: "declared-version-coherence",
        plane: "boot",
        verdict: "violated",
        subject: { kind: "composition", id: "core-ui" },
        detail: `the core ui cannot resolve its shared singletons (its build would fail too): ${message}`,
      },
    ];
  }
  if (!serving) return [];
  const checks: RequirementCheck[] = [];
  for (const [id, plugin] of Object.entries(runtimeConfig.plugins ?? {})) {
    const ui = plugin?.ui;
    if (ui?.source !== "local" || !ui.localPath) continue;
    let local: Record<string, string>;
    try {
      local = resolveVersions(ui.localPath);
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      checks.push({
        requirement: "declared-version-coherence",
        plane: "boot",
        verdict: "violated",
        subject: { kind: "remote", id },
        detail: `plugin ui "${id}" cannot resolve its shared singletons (its build would fail too): ${message}`,
      });
      continue;
    }
    const mismatch = firstUiVersionMismatch(serving, local);
    if (!mismatch) {
      checks.push({
        requirement: "declared-version-coherence",
        plane: "boot",
        verdict: "holds",
        subject: { kind: "remote", id },
      });
      continue;
    }
    const filter = uiPackageName(ui.localPath, id);
    checks.push({
      requirement: "declared-version-coherence",
      plane: "boot",
      verdict: "violated",
      subject: { kind: "remote", id },
      expected: `${mismatch.name} ${mismatch.expected}`,
      actual: `${mismatch.name} ${mismatch.actual}`,
      remediation: `pnpm --filter ${filter} add ${mismatch.name}@${mismatch.expected}`,
      detail:
        `plugin ui "${id}" resolves ${mismatch.name} ${mismatch.actual} but the serving core ui embeds ` +
        `${mismatch.name} ${mismatch.expected} — two copies of ${mismatch.name} crash the page at runtime. ` +
        `Fix: align the plugin's ${mismatch.name} version with the catalog: ` +
        `pnpm --filter ${filter} add ${mismatch.name}@${mismatch.expected}`,
    });
  }
  return checks;
};

/**
 * The pairwise half: the local origins (plugin uis) against each other —
 * the boot guard's conflict relation, over the same declarations. The core
 * ui is the reference and stays out: plugin-vs-serving is the coherence
 * check above, so a finding never reports twice.
 */
export const devVersionConflictChecks = (
  runtimeConfig: RuntimeConfig,
  options: DevUiCoherenceOptions = {},
): RequirementCheck[] => {
  const resolveVersions = options.resolveVersions ?? resolvedUiSharedVersions;
  let serving: Record<string, string> | null;
  try {
    serving = servingUiSingletonVersions(runtimeConfig.ui, resolveVersions);
  } catch {
    return [];
  }
  if (!serving) return [];
  const declared: OriginVersions[] = [];
  for (const [id, plugin] of Object.entries(runtimeConfig.plugins ?? {})) {
    const ui = plugin?.ui;
    if (ui?.source !== "local" || !ui.localPath) continue;
    try {
      declared.push({ origin: id, versions: resolveVersions(ui.localPath) });
    } catch {}
  }
  return findVersionConflicts(declared).map((conflict) => {
    const reference = conflict.declaredBy[0]!;
    return {
      requirement: "declared-version-coherence",
      plane: "boot" as const,
      verdict: "violated" as const,
      subject: { kind: "dependency" as const, id: conflict.name },
      expected: `${reference.origin} ${reference.version}`,
      actual: `${conflict.misaligned.origin} ${conflict.misaligned.version}`,
      remediation: "`bos upgrade` realigns the platform pin; `bos deploy` rebuilds against it",
      detail: describeConflict(conflict),
    };
  });
};

export const devUiCoherenceFailures = (
  runtimeConfig: RuntimeConfig,
  options: DevUiCoherenceOptions = {},
): string[] =>
  devUiCoherenceChecks(runtimeConfig, options)
    .filter((check) => check.verdict === "violated")
    .map((check) => check.detail)
    .filter((detail): detail is string => detail !== undefined);
