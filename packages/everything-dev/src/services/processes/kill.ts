import { spawnSync } from "node:child_process";
import { Clock, Effect } from "effect";
import { formatUnknownError } from "../../utils/errors";
import { isPidAlive } from "./registry";

interface KillEscalationOptions {
  terminateMs?: number;
  signal?: NodeJS.Signals;
}

const DEFAULT_TERMINATE_MS = 5000;
const POLL_INTERVAL_MS = 250;

const groupKill = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ESRCH") {
        console.warn(`[processes] kill ${pid} (${signal}) failed: ${formatUnknownError(cause)}`);
      }
    }
  }
};

interface ProcessTableRow {
  pid: number;
  ppid: number;
  pgid: number;
}

const readProcessTable = (): ProcessTableRow[] => {
  const { status, stdout } = spawnSync("ps", ["-eo", "pid=,ppid=,pgid="], { encoding: "utf8" });
  if (status !== 0 || !stdout) return [];
  const rows: ProcessTableRow[] = [];
  for (const line of stdout.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const pgid = Number(parts[2]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(pgid)) continue;
    rows.push({ pid, ppid, pgid });
  }
  return rows;
};

export const descendantGroupIds = (rootPid: number): number[] => {
  if (rootPid <= 1) return [];
  const rows = readProcessTable();
  if (rows.length === 0) return [rootPid];
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const childrenOf = new Map<number, number[]>();
  for (const row of rows) {
    const siblings = childrenOf.get(row.ppid);
    if (siblings) siblings.push(row.pid);
    else childrenOf.set(row.ppid, [row.pid]);
  }
  const groups = new Set<number>();
  const seen = new Set<number>([rootPid]);
  const stack = [rootPid];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const row = byPid.get(current);
    if (row && row.pgid !== process.pid) groups.add(row.pgid);
    for (const child of childrenOf.get(current) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        stack.push(child);
      }
    }
  }
  return [...groups];
};

// Hard-kill every group under a live root's closure (#1734, ADR 0048).
export const reapTree = (pid: number): void => {
  if (pid <= 1 || pid === process.pid) return;
  for (const group of descendantGroupIds(pid)) groupKill(group, "SIGKILL");
  groupKill(pid, "SIGKILL");
};

const waitGone = (pid: number, timeoutMs: number): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const deadline = started + timeoutMs;
    while (isPidAlive(pid)) {
      const now = yield* Clock.currentTimeMillis;
      if (now >= deadline) return false;
      yield* Effect.sleep(POLL_INTERVAL_MS);
    }
    return true;
  });

// killProcessGroupEscalating mirrors the dev session's per-child kill:
// signal the descendant-tree closure, wait, then SIGKILL survivors.
export const killProcessGroupEscalating = (
  pid: number,
  options?: KillEscalationOptions,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const terminateMs = options?.terminateMs ?? DEFAULT_TERMINATE_MS;
    const signal = options?.signal ?? "SIGTERM";
    if (pid <= 1 || pid === process.pid) return;
    if (!isPidAlive(pid)) return;
    const sweep = (sig: NodeJS.Signals) =>
      Effect.forEach(descendantGroupIds(pid), (group) => Effect.sync(() => groupKill(group, sig)), {
        concurrency: "unbounded",
      }).pipe(Effect.andThen(Effect.sync(() => groupKill(pid, sig))), Effect.ignore);
    yield* sweep(signal);
    if (signal === "SIGKILL") return;
    const gone = yield* waitGone(pid, terminateMs);
    if (!gone) {
      yield* sweep("SIGKILL");
      yield* waitGone(pid, 1000);
    }
  });

// reapGroup hard-kills a process group with direct-pid fallback — the
// post-escalation cleanup for service trees and their watcher grandchildren.
export const reapGroup = (pid: number): void => {
  if (pid <= 1 || pid === process.pid) return;
  groupKill(pid, "SIGKILL");
};
