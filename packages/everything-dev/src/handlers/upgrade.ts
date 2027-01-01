import { dirname, resolve } from "node:path";
import process from "node:process";
import { Effect, Result } from "effect";
import { planUpgradeInteraction } from "../cli/upgrade-plan";
import { findConfigPath, MISSING_CONFIG_MESSAGE, readAuthoredConfigInput } from "../config";
import type { UpgradeOptions, UpgradeResult } from "../contract";
import { readInstalledFrameworkVersion } from "../services/framework-version";
import { ManifestService, type ResolvedPlatformManifest } from "../services/platform/manifest";
import { upgradeTemplateEffect } from "../services/scaffold/upgrade";
import {
  applyV1Tree,
  auditV1Tree,
  GateBlocked,
  isV2Tree,
  maintainV1Tree,
  toPlainFinding,
} from "../services/scaffold/upgrade-audit";
import { renderCause, UpgradePhaseFailure } from "../services/scaffold/upgrade-phases";
import { readWorkspaceCatalog } from "../services/workspace/catalog";
import { findWorkspaceRoot } from "../services/workspace/discovery";
import type { BosBuilder } from "./shared";

const _nodeEnvProduction = (): boolean => process.env.NODE_ENV === "production";

/**
 * The mf-check gate's summation — the one place deciding `bos check --leg composition`'s
 * exit status. Every side gate rides the conjunction: a red ui-compat report
 * (#546) fails the command exactly like an incompatible plugin manifest,
 * so CI drift gates and the deploy smoke cannot pass a version-conflicted composition.
 */
const _envOf = (name: string): string | undefined => process.env[name];
/**
 * Progress printed mid-flow on purpose: each `Checking …` line precedes a
 * blocking per-workspace typecheck, so it cannot ride the result (#1635).
 */
const _stageLog = (message: string): void => {
  console.log(message);
};

const toErrorResult = (message: string): UpgradeResult => ({
  status: "error",
  packages: [],
  error: message,
});
const gateBlockResult = (gate: GateBlocked): UpgradeResult => ({
  status: "gate-blocked",
  packages: [],
  blockers: gate.findings.map(toPlainFinding),
});

const v1Train = Effect.fn("upgrade.v1Train")(function* (
  projectDir: string,
  input: UpgradeOptions,
): Effect.fn.Return<UpgradeResult, GateBlocked | UpgradePhaseFailure> {
  const v1Leg = <A>(body: () => Promise<A>) =>
    Effect.tryPromise({
      try: body,
      catch: (cause) =>
        cause instanceof GateBlocked ? cause : new UpgradePhaseFailure({ phase: "v1", cause }),
    });
  if (input.maintain && input.maintain.length > 0) {
    const migrated: string[] = [];
    const notes: string[] = [];
    for (const step of input.maintain) {
      const result = yield* v1Leg(() => maintainV1Tree(projectDir, step, input.dryRun));
      for (const path of result.writes) migrated.push(`${step}: wrote ${path}`);
      for (const path of result.deletes) migrated.push(`${step}: deleted ${path}`);
      for (const note of result.notes) notes.push(`${step}: ${note}`);
    }
    return {
      status: input.dryRun ? "dry-run" : "upgraded",
      packages: [],
      migrated,
      notes,
    } satisfies UpgradeResult;
  }
  if (isV2Tree(projectDir)) {
    return {
      status: "already-upgraded",
      packages: [],
      notes: [
        "bos.app.ts present — this tree is already on the v2 train; nothing to audit or apply",
      ],
    } satisfies UpgradeResult;
  }
  if (input.audit) {
    const outcome = yield* v1Leg(() => auditV1Tree(projectDir));
    const auditResult = {
      tier: outcome.tier,
      findings: [...outcome.findings],
      manifest: outcome.manifest,
    };
    return outcome.gateBlocked
      ? ({
          status: "gate-blocked",
          packages: [],
          audit: auditResult,
          blockers: [...outcome.findings].filter((f) => f.severity === "blocker"),
        } satisfies UpgradeResult)
      : ({ status: "audit", packages: [], audit: auditResult } satisfies UpgradeResult);
  }
  const outcome = yield* v1Leg(() =>
    applyV1Tree(projectDir, input.dryRun, { uiSeamShim: input.uiSeamShim }),
  );
  if (!outcome.ok) {
    return {
      status: "gate-blocked",
      packages: [],
      blockers: [...outcome.blockers],
    } satisfies UpgradeResult;
  }
  return {
    status: input.dryRun ? "dry-run" : "upgraded",
    packages: [],
    migrated: outcome.outcome.migrated,
    notes: outcome.outcome.notes,
  } satisfies UpgradeResult;
});

export function registerUpgrade(builder: BosBuilder) {
  return {
    upgrade: builder.upgrade.effect(function* (_opts, input) {
      const configPathResult = yield* Effect.result(
        Effect.try({
          try: () => findConfigPath(),
          catch: (cause) => new UpgradePhaseFailure({ phase: "prepare", cause }),
        }),
      );
      if (Result.isFailure(configPathResult)) {
        return toErrorResult(renderCause(configPathResult.failure)) satisfies UpgradeResult;
      }
      const configPath = configPathResult.success;
      if (!configPath) {
        return {
          status: "error",
          packages: [],
          error: `${MISSING_CONFIG_MESSAGE} in current directory`,
        } satisfies UpgradeResult;
      }

      const projectDir = resolve(dirname(configPath));

      if (input.from === "v1") {
        return yield* v1Train(projectDir, input).pipe(
          Effect.catchTags({
            GateBlocked: (gate) => Effect.succeed(gateBlockResult(gate)),
            UpgradePhaseFailure: (error) => Effect.succeed(toErrorResult(error.message)),
          }),
        );
      }

      const decisionResult = yield* Effect.result(
        Effect.tryPromise({
          try: () => planUpgradeInteraction(projectDir, input),
          catch: (cause) => new UpgradePhaseFailure({ phase: "prepare", cause }),
        }),
      );
      if (Result.isFailure(decisionResult)) {
        return toErrorResult(renderCause(decisionResult.failure)) satisfies UpgradeResult;
      }
      const decision = decisionResult.success;
      if (decision === null) {
        return { status: "cancelled", packages: [] } satisfies UpgradeResult;
      }
      return yield* upgradeTemplateEffect(projectDir, { ...input, ...decision }).pipe(
        Effect.catch((error) => Effect.succeed(toErrorResult(renderCause(error)))),
      );
    }),

    manifest: builder.manifest.effect(function* (_opts, input) {
      const manifestService = yield* ManifestService;
      return yield* Effect.promise(async () => {
        // In-image: the booted host self-describes (ADR 0034 pt 1) — the
        // staged manifest is the release's own bytes; a compat check of the
        // image against itself is trivially consistent.
        const inImage = manifestService.readInImagePlatformManifest();
        if (inImage) {
          return {
            status: "ok" as const,
            version: inImage.frameworkVersion,
            source: "in-image",
            ...(input.check ? { compat: { ok: true, violations: [] } } : {}),
          };
        }

        const configPath = findConfigPath();
        if (!configPath) {
          return {
            status: "absent" as const,
            version: null,
            error: `${MISSING_CONFIG_MESSAGE} — and the in-image platform manifest is absent (non-framework image)`,
          };
        }
        const projectDir = resolve(dirname(configPath));
        try {
          const authoredConfig =
            ((await readAuthoredConfigInput()) as Record<string, unknown> | null) ?? {};
          let resolved: ResolvedPlatformManifest | null;
          let drift: { pinned: string; published: string } | undefined;
          try {
            resolved = await manifestService.resolvePlatformManifest({
              configDir: projectDir,
              localConfig: authoredConfig,
              platformVersion: readInstalledFrameworkVersion(projectDir, "everything-dev"),
            });
          } catch (pinError) {
            // The authored release names a release the chain no longer
            // serves (#546) — resolve the latest published manifest so the
            // report names the drift, not the cryptic pin-not-found error.
            const latest = await manifestService.resolvePlatformManifest({
              configDir: projectDir,
              localConfig: { ...authoredConfig, release: undefined },
            });
            if (!latest) throw pinError;
            resolved = latest;
            const authored =
              typeof authoredConfig.release === "string" ? authoredConfig.release : undefined;
            drift = authored
              ? { pinned: authored, published: latest.manifest.frameworkVersion }
              : undefined;
          }
          if (!resolved) {
            return { status: "absent" as const, version: null };
          }
          if (drift) {
            return {
              status: "fail" as const,
              version: drift.published,
              source: `bos://${resolved.source.account}/${resolved.source.gateway}`,
              drift,
              error: `parent release is ${drift.published} (published at bos://${resolved.source.account}/${resolved.source.gateway}), you target ${drift.pinned} — run \`bos upgrade\` to realign`,
            };
          }
          const base = {
            status: "ok" as const,
            version: resolved.manifest.frameworkVersion,
            source: `bos://${resolved.source.account}/${resolved.source.gateway}`,
            fromCache: resolved.fromCache,
            provenance: resolved.provenance,
          };
          if (!input.check) {
            return base;
          }
          const root = findWorkspaceRoot(projectDir)?.dir ?? projectDir;
          const violations = manifestService.checkPlatformCompat(resolved.manifest, {
            platformVersion: readInstalledFrameworkVersion(projectDir, "everything-dev"),
            catalog: readWorkspaceCatalog(root),
          });
          return { ...base, compat: { ok: violations.length === 0, violations } };
        } catch (e) {
          return {
            status: "fail" as const,
            version: null,
            error: e instanceof Error ? e.message : String(e),
          };
        }
      });
    }),
  };
}
