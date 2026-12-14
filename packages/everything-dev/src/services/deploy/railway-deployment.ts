import { Duration, Effect, Option } from "effect";
import { run } from "../../utils/run";
import { waitFor } from "./wait-for";

export interface RailwayDeployment {
  id: string;
  status: string;
  createdAt: string;
  createdMs: number;
  meta?: unknown;
}

export type RailwayDeploymentVerdict =
  | { status: "success" | "failed"; deployment: RailwayDeployment }
  | { status: "pending" }
  | { status: "unknown"; detail: string };

export const RAILWAY_CLOCK_SKEW_MS = 60_000;
export const RAILWAY_DEPLOYMENT_INTERVAL_MS = 5_000;
export const RAILWAY_DEPLOYMENT_MAX_READ_FAILURES = 3;
const FAILED_STATUSES = new Set(["FAILED", "CRASHED"]);

export function parseRailwayDeployments(stdout: string): RailwayDeployment[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const rows: RailwayDeployment[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const { id, status, createdAt, meta } = row as Record<string, unknown>;
    if (typeof id !== "string" || typeof status !== "string") continue;
    if (typeof createdAt !== "string") continue;
    const createdMs = Date.parse(createdAt);
    if (Number.isNaN(createdMs)) continue;
    rows.push({
      id,
      status: status.toUpperCase(),
      createdAt,
      createdMs,
      ...(meta === undefined ? {} : { meta }),
    });
  }
  return rows;
}

export function selectTriggeredDeployment(
  deployments: readonly RailwayDeployment[],
  notBefore: number,
): RailwayDeployment | undefined {
  const floor = notBefore - RAILWAY_CLOCK_SKEW_MS;
  return deployments
    .filter((deployment) => deployment.createdMs >= floor)
    .sort((a, b) => b.createdMs - a.createdMs)[0];
}

export function verdictFor(deployment: RailwayDeployment | undefined): RailwayDeploymentVerdict {
  if (!deployment) return { status: "pending" };
  if (deployment.status === "SUCCESS") return { status: "success", deployment };
  if (FAILED_STATUSES.has(deployment.status)) return { status: "failed", deployment };
  return { status: "pending" };
}

export type RailwayDeploymentWatch = RailwayDeploymentVerdict & { attempts: number };

export async function waitForRailwayDeployment(input: {
  service: string;
  configDir: string;
  notBefore: number;
  budgetMs?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  runRailway?: typeof run;
}): Promise<RailwayDeploymentWatch> {
  return Effect.runPromise(waitForRailwayDeploymentEffect(input));
}

export const waitForRailwayDeploymentEffect = (input: {
  service: string;
  configDir: string;
  notBefore: number;
  budgetMs?: number;
  intervalMs?: number;
  runRailway?: typeof run;
}): Effect.Effect<RailwayDeploymentWatch, never> => {
  const runRailway = input.runRailway ?? run;
  const budgetMs = input.budgetMs ?? 8 * 60_000;
  return waitFor({
    budget: Duration.millis(budgetMs),
    sample: Effect.tryPromise({
      try: async () => {
        const result = await runRailway(
          "railway",
          ["deployment", "list", "--service", input.service, "--limit", "5", "--json"],
          { cwd: input.configDir, capture: true },
        );
        const rows =
          result && result.exitCode === 0 ? parseRailwayDeployments(result.stdout) : undefined;
        if (!rows) throw new Error("railway deployment list failed or printed an unreadable shape");
        return rows;
      },
      catch: (error: unknown) => error,
    }),
    decide: (rows, attempt) => {
      const verdict = verdictFor(selectTriggeredDeployment(rows, input.notBefore));
      return verdict.status !== "pending"
        ? Option.some({ ...verdict, attempts: attempt } satisfies RailwayDeploymentWatch)
        : Option.none();
    },
    delay: () => Duration.millis(input.intervalMs ?? RAILWAY_DEPLOYMENT_INTERVAL_MS),
    maxConsecutiveFailures: RAILWAY_DEPLOYMENT_MAX_READ_FAILURES,
  }).pipe(
    Effect.catchTag("WaitForAbandoned", (abandoned) =>
      Effect.succeed({
        status: "unknown" as const,
        detail: "railway deployment list failed or printed an unreadable shape",
        attempts: abandoned.attempts,
      }),
    ),
    Effect.catchTag("WaitForExpired", (expired) =>
      Effect.succeed({
        status: "unknown" as const,
        detail: `no terminal deployment within ${Math.round(budgetMs / 60_000)}m of the redeploy`,
        attempts: expired.attempts,
      }),
    ),
  );
};
