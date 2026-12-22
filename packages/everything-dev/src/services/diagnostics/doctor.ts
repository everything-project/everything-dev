import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ComposeSlot, pairSlots } from "../compose/report";
import { runBrowserMountGate } from "../dev/browser-gate";
import { type CompositionArtifacts, compositionArtifacts } from "./artifacts";
import { type ResolvedOrigin, resolveOrigin } from "./origin";
import { type RelayerCheck, relayerHealth } from "./relayer";
import { type ServedState, servedState } from "./served-state";
import { type SessionState, sessionState } from "./session-state";
import { recentUnitErrors, type UnitError } from "./unit-errors";

/**
 * The doctor join (ADR 0080 L2): every L1 reader composed into one
 * descriptive report. Read-only — doctor reports, gates gate.
 */

export interface DoctorReportOptions {
  readonly projectDir: string;
  /** The resolved session's identity fields — doctor renders, it never resolves. */
  readonly identity?: {
    readonly extends?: string;
    readonly account?: string;
    readonly domain?: string;
    readonly title?: string;
    readonly release?: string;
  } | null;
  /** The resolution session's drained warnings (#1725) — e.g. unresolved pinned manifests. */
  readonly resolutionWarnings?: readonly string[];
  readonly tail?: number;
  readonly browser?: boolean;
  readonly timeoutMs?: number;
  readonly url?: string | undefined;
}

export interface IdentitySection {
  readonly extends?: string;
  readonly account?: string;
  readonly domain?: string;
  readonly title?: string;
  readonly release?: string;
}

export interface DriftFinding {
  readonly kind: "artifact-session";
  readonly detail: string;
}

export interface DoctorReport {
  readonly session: SessionState;
  readonly identity: IdentitySection;
  readonly artifacts: CompositionArtifacts;
  readonly origin: ResolvedOrigin | null;
  readonly serving: ServedState | null;
  readonly slots: readonly ComposeSlot[];
  readonly routes: readonly { path: string | null; owner: string; mount: string }[];
  readonly recentErrors: readonly UnitError[];
  readonly resolutionWarnings: readonly string[];
  readonly relayer: RelayerCheck;
  readonly browser?: { readonly status: "passed" | "failed" | "skipped"; readonly detail: string };
  readonly drift: readonly DriftFinding[];
}

export async function doctorReport(opts: DoctorReportOptions): Promise<DoctorReport> {
  const { projectDir } = opts;
  const session = sessionState(projectDir);
  const identity: IdentitySection = {
    ...(opts.identity?.extends ? { extends: opts.identity.extends } : {}),
    ...(opts.identity?.account ? { account: opts.identity.account } : {}),
    ...(opts.identity?.domain ? { domain: opts.identity.domain } : {}),
    ...(opts.identity?.title ? { title: opts.identity.title } : {}),
    ...(opts.identity?.release ? { release: opts.identity.release } : {}),
  };
  const artifacts = compositionArtifacts(projectDir);
  const origin = await resolveOrigin(projectDir, { url: opts.url });
  const serving = origin
    ? await servedState(origin.origin, { lock: artifacts.lock, timeoutMs: opts.timeoutMs })
    : null;
  const recentErrors = await recentUnitErrors(projectDir, { tail: opts.tail });
  const relayer = await relayerHealth(projectDir);

  let browser: DoctorReport["browser"];
  if (opts.browser && origin) {
    const gate = await runBrowserMountGate({ origin: origin.origin });
    browser = { status: gate.status, detail: gate.detail };
  }

  return {
    session,
    identity,
    artifacts,
    origin,
    serving,
    slots: pairSlots(artifacts.lock, serving?.reachable ? serving.version : null),
    routes: artifacts.map?.routes ?? [],
    recentErrors,
    resolutionWarnings: opts.resolutionWarnings ?? [],
    relayer,
    ...(browser ? { browser } : {}),
    drift: artifactDrift(projectDir, artifacts),
  };
}

/**
 * The #1765 drift class: the route tree composing fewer routes than the
 * composition map carries. Counts, not path equality — mounted routes'
 * tree paths differ from the map's pre-mount paths.
 */
function artifactDrift(
  projectDir: string,
  artifacts: CompositionArtifacts,
): readonly DriftFinding[] {
  if (!artifacts.map) return [];
  const mapComposed = artifacts.map.routes.filter(
    (route) =>
      route.owner !== "ui" && route.path && !route.path.includes("$") && !route.path.endsWith("/"),
  ).length;
  if (mapComposed === 0) return [];
  const routeTreePath = join(projectDir, "ui", "src", "routeTree.gen.ts");
  if (!existsSync(routeTreePath)) return [];
  const routeTree = readFileSync(routeTreePath, "utf8");
  const treeComposed = (routeTree.match(/: typeof Composed/g) ?? []).length;
  if (treeComposed >= mapComposed) return [];
  return [
    {
      kind: "artifact-session" as const,
      detail: `the generated route tree composes ${treeComposed} route(s) but the composition map carries ${mapComposed} — a core-only regeneration while a dev session held the project; run bos types gen without a live session`,
    },
  ];
}
