import { Effect } from "effect";
import type { BosConfig } from "../../types";
import { compositionArtifacts } from "../diagnostics/artifacts";
import { routeTreeDrift } from "../diagnostics/routes-gate";
import { checkFederationCompat, checkUiCompositionCompat } from "../federation/service";
import { readInstalledFrameworkVersion } from "../framework-version";
import { checkPlatformCompat, resolvePlatformManifest } from "../platform/manifest";
import { readWorkspaceCatalog } from "../workspace/catalog";
import { findWorkspaceRoot } from "../workspace/discovery";
import { type CompositionChecker, declareChecker, type RequirementCheck } from "./verdict";

type Plane = "boot" | "load" | "publish" | "serve" | "audit";

/**
 * The requirement checkers over the services that already exist (ADR 0084):
 * each wraps one home module's gate in the `RequirementCheck` record and
 * declares the earliest plane it gates at. No check logic lives here beyond
 * the shape mapping — the verdict is data, a crashed gate degrades to
 * `skipped` (the walker turns the verdict red), and a gate that cannot run
 * (no manifest, unreachable host, missing map) is `skipped` too: cannot
 * check is not a violation.
 */

const holds = (requirement: string, plane: Plane): RequirementCheck => ({
  requirement,
  plane,
  verdict: "holds",
});

const skippedCheck = (requirement: string, plane: Plane, detail: string): RequirementCheck => ({
  requirement,
  plane,
  verdict: "skipped",
  subject: { kind: "composition", id: "composition" },
  detail,
});

interface ManifestCompatCheckerInput {
  readonly authored: BosConfig;
  readonly configDir: string;
}

const MANIFEST_COMPAT = "Upgrade & sync";

export const manifestCompatChecker = (input: ManifestCompatCheckerInput): CompositionChecker =>
  declareChecker(
    MANIFEST_COMPAT,
    "publish",
    Effect.promise(async () => {
      const { authored, configDir } = input;
      const root = findWorkspaceRoot(configDir)?.dir ?? configDir;
      let resolved: Awaited<ReturnType<typeof resolvePlatformManifest>> | undefined;
      try {
        resolved = await resolvePlatformManifest({
          configDir,
          localConfig: authored,
          platformVersion: readInstalledFrameworkVersion(configDir, "everything-dev"),
        });
      } catch (error) {
        return [
          skippedCheck(
            MANIFEST_COMPAT,
            "publish",
            `release manifest resolution failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ];
      }
      if (!resolved) {
        return [
          skippedCheck(
            MANIFEST_COMPAT,
            "publish",
            "no release manifest resolves — compat gate not applicable",
          ),
        ];
      }
      const violations = checkPlatformCompat(resolved.manifest, {
        platformVersion: readInstalledFrameworkVersion(configDir, "everything-dev"),
        catalog: readWorkspaceCatalog(root),
      });
      if (violations.length === 0) return [holds(MANIFEST_COMPAT, "publish")];
      return violations.map((violation) => ({
        requirement: MANIFEST_COMPAT,
        plane: "publish" as const,
        verdict: "violated" as const,
        subject: { kind: "composition" as const, id: violation.kind },
        expected: "the release pin holds",
        actual: violation.message,
        remediation: "`bos upgrade` realigns the release pin; `bos deploy` rebuilds against it",
        detail: `${violation.kind}: ${violation.message}`,
      }));
    }),
  );

interface FederatedCompatCheckerInput {
  readonly authored: BosConfig | null;
  readonly timeoutMs?: number;
}

const FEDERATED_COMPAT = "Composes and boots";

export const federatedCompatChecker = (input: FederatedCompatCheckerInput): CompositionChecker =>
  declareChecker(
    FEDERATED_COMPAT,
    "load",
    Effect.promise(async () => {
      const { authored } = input;
      if (!authored) {
        return [
          skippedCheck(
            FEDERATED_COMPAT,
            "load",
            "no authored config to check the federation composition against",
          ),
        ];
      }
      const timeoutMs = input.timeoutMs ?? 15_000;
      const report = await checkFederationCompat(authored, { timeoutMs });
      const ui = await checkUiCompositionCompat(authored, { timeoutMs });

      if (!report.hostReachable) {
        return [
          skippedCheck(
            FEDERATED_COMPAT,
            "load",
            `host unreachable — the load-plane gates need a serving host: ${report.hostReason ?? "no detail"}`,
          ),
        ];
      }
      const checks: RequirementCheck[] = [];
      for (const remote of report.remotes) {
        if (remote.ok) continue;
        checks.push({
          requirement: FEDERATED_COMPAT,
          plane: "load",
          verdict: "violated",
          subject: { kind: "remote", id: remote.role },
          expected: "remote compatible with the host's shared map",
          actual: remote.url,
          remediation: "redeploy the host and this remote together (`bos deploy --packages local`)",
          detail: `${remote.role} ${remote.url}: ${remote.reason ?? "incompatible"}`,
        });
      }
      for (const remote of ui.remotes) {
        if (remote.ok) continue;
        checks.push({
          requirement: FEDERATED_COMPAT,
          plane: "load",
          verdict: "violated",
          subject: { kind: "remote", id: remote.remote },
          expected: "ui manifest agrees with the composition's shared singletons",
          actual: remote.url,
          remediation: "`bos upgrade` realigns the platform pin; `bos deploy` rebuilds against it",
          detail: `ui ${remote.url}: ${remote.reason ?? "version conflict"}`,
        });
      }
      if (checks.length === 0) return [holds(FEDERATED_COMPAT, "load")];
      return checks;
    }),
  );

const ROUTES_PARITY = "Route composition";

export const routesParityChecker = (projectDir: string): CompositionChecker =>
  declareChecker(
    ROUTES_PARITY,
    "publish",
    Effect.sync(() => {
      const artifacts = compositionArtifacts(projectDir);
      if (!artifacts.map) {
        return [
          skippedCheck(
            ROUTES_PARITY,
            "publish",
            "no generated composition map — the routes gate is not applicable",
          ),
        ];
      }
      const drift = routeTreeDrift(projectDir, artifacts.map);
      if (drift.length === 0) return [holds(ROUTES_PARITY, "publish")];
      return drift.map((detail) => ({
        requirement: ROUTES_PARITY,
        plane: "publish" as const,
        verdict: "violated" as const,
        subject: { kind: "route" as const, id: "generated-route-tree" },
        remediation:
          "regenerate the route tree (`bos check --leg manifest` / `bos dev` regenerates it)",
        detail,
      }));
    }),
  );
