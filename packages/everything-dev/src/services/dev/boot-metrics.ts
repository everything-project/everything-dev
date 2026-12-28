import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { PhaseTiming } from "../../utils/timing";
import { NodeIoLayer } from "../platform/node-io";

export interface BootMetricsService {
  name: string;
  source?: string;
  startingMs: number;
  readyMs: number | null;
  status: string;
  message?: string;
}

export interface BootMetrics {
  mode: string;
  startedAt: string;
  ssr: boolean;
  cold: boolean;
  totalToReadyMs: number;
  previousTotalToReadyMs: number | null;
  phases: PhaseTiming[];
  services: BootMetricsService[];
}

export async function writeBootMetrics(configDir: string, metrics: BootMetrics): Promise<void> {
  try {
    await Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = path.join(configDir, ".bos");
          yield* fs.makeDirectory(dir, { recursive: true });
          yield* fs.writeFileString(
            path.join(dir, "boot-metrics.json"),
            `${JSON.stringify(metrics, null, 2)}\n`,
          );
        }),
        NodeIoLayer,
      ),
    );
  } catch {}
}

export function readPreviousBootMetricsSync(configDir: string): BootMetrics | null {
  try {
    const raw = readFileSync(join(configDir, ".bos", "boot-metrics.json"), "utf8");
    return JSON.parse(raw) as BootMetrics;
  } catch {
    return null;
  }
}

export function formatBootAnatomy(metrics: BootMetrics): string[] {
  const lines = [
    `boot anatomy — ${metrics.mode}${metrics.ssr ? " (ssr)" : ""} · ${metrics.cold ? "cold" : "warm"} · ready in ${metrics.totalToReadyMs}ms`,
  ];
  if (metrics.previousTotalToReadyMs !== null) {
    lines.push(
      `  previous boot: ${metrics.previousTotalToReadyMs}ms (${metrics.totalToReadyMs - metrics.previousTotalToReadyMs >= 0 ? "+" : ""}${metrics.totalToReadyMs - metrics.previousTotalToReadyMs}ms)`,
    );
  }
  for (const phase of metrics.phases) {
    lines.push(`  ${phase.name.padEnd(22)} ${phase.durationMs}ms`);
  }
  for (const service of metrics.services) {
    const ready =
      service.readyMs === null
        ? service.status
        : `${service.readyMs - service.startingMs}ms to ready`;
    lines.push(`  ${service.name.padEnd(22)} ${ready}`);
  }
  return lines;
}
