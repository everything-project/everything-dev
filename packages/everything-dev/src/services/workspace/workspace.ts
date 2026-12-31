import { Data } from "effect";
import { run } from "../../utils/run";
import { findWorkspaceRoot, localDepsOf, type WorkspaceMember } from "./discovery";
import type { RemoteBuildCache } from "./remote-build-cache";
import {
  contentHashStalenessOracle,
  mtimeStalenessOracle,
  type StalenessOracle,
} from "./staleness";

export interface DepsReport {
  readonly rebuilt: readonly WorkspaceMember[];
  readonly fresh: readonly WorkspaceMember[];
}

interface DepsBuildFailureEntry {
  readonly member: WorkspaceMember;
  readonly exitCode: number;
  readonly output: string;
}

export class DepsBuildFailure extends Data.TaggedError("DepsBuildFailure")<{
  readonly failures: readonly DepsBuildFailureEntry[];
}> {
  override get message() {
    const detail = this.failures
      .map(
        (failure) =>
          `${failure.member.name} (exit ${failure.exitCode})\n${outputTail(failure.output)}`,
      )
      .join("\n\n");
    return `workspace dependency builds failed:\n${detail}`;
  }
}

export async function ensureFreshDeps(
  startDir: string,
  targetDirs: readonly string[],
  opts?: {
    readonly force?: boolean;
    /** ADR 0018 build-mode contract: every build child gets the same env; callers
     * passing nothing keep the ambient env (dev-time staleness rebuilds). */
    readonly env?: Record<string, string>;
    /** Staleness oracle seam (#424); force skips the oracle entirely. */
    readonly oracle?: StalenessOracle;
    readonly remote?: RemoteBuildCache | null;
  },
): Promise<DepsReport> {
  const root = findWorkspaceRoot(startDir);
  if (!root) return { rebuilt: [], fresh: [] };

  const closure = localDepsOf(root, targetDirs);
  const force = opts?.force ?? false;
  const oracle =
    opts?.oracle ??
    (root.members.length > 0
      ? contentHashStalenessOracle(root.dir, root.members, { remote: opts?.remote ?? null })
      : mtimeStalenessOracle);
  const judgements = await Promise.all(
    closure.map(async (member) => force || (await oracle.isStale(member))),
  );
  const rebuilt = closure.filter((_, index) => judgements[index]);
  const fresh = closure.filter((_, index) => !judgements[index]);

  const failures: DepsBuildFailureEntry[] = [];
  const builtOk: WorkspaceMember[] = [];
  // Layered order: dts emit resolves types through dependency dists, so
  // building the stale closure in parallel raced (rc.1 collapsed to `any`).
  for (const layer of buildLayers(rebuilt)) {
    const results = await Promise.allSettled(
      layer.map((member) =>
        run("pnpm", ["run", "build"], {
          cwd: member.dir,
          capture: true,
          env: opts?.env,
        }),
      ),
    );
    const layerFailures = results.flatMap((result, index) => {
      const member = layer[index];
      if (!member) return [];
      const value = result.status === "fulfilled" ? result.value : undefined;
      if (value && value.exitCode === 0) {
        builtOk.push(member);
        return [];
      }
      const output = value
        ? `${value.stdout}\n${value.stderr}`
        : result.status === "rejected"
          ? String(result.reason)
          : "";
      return [
        {
          member,
          exitCode: value ? (value.exitCode ?? 1) : 1,
          output,
        },
      ];
    });
    failures.push(...layerFailures);
    if (failures.length > 0) break;
  }
  if (failures.length > 0) throw new DepsBuildFailure({ failures });

  for (const member of builtOk) {
    await oracle.recordBuilt?.(member);
  }

  return { rebuilt, fresh };
}

export function buildLayers(members: readonly WorkspaceMember[]): readonly WorkspaceMember[][] {
  const byName = new Map(members.map((member) => [member.name, member]));
  const remaining = new Set(members.map((member) => member.name));
  const layers: WorkspaceMember[][] = [];
  while (remaining.size > 0) {
    const layer = members.filter(
      (member) =>
        remaining.has(member.name) &&
        member.localDeps.every((dep) => !byName.has(dep) || !remaining.has(dep)),
    );
    if (layer.length === 0) {
      throw new Error(`dependency cycle in workspace closure: ${[...remaining].join(", ")}`);
    }
    for (const member of layer) remaining.delete(member.name);
    layers.push(layer);
  }
  return layers;
}

function outputTail(output: string): string {
  const lines = output.trim().split("\n");
  return lines.slice(-10).join("\n");
}
