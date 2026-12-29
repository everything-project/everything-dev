import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { reapTree } from "./kill";
import { isPidAlive } from "./registry";

export interface StaticSlotOrphan {
  pid: number;
  dir: string;
  port?: number;
  command: string;
}

const listProcessLines = async (): Promise<string[]> =>
  new Promise((resolvePromise, reject) => {
    execFile("ps", ["ax", "-o", "pid=,ppid=,command="], { timeout: 5000 }, (error, stdout) => {
      if (error && !stdout) reject(error);
      else resolvePromise(stdout.split("\n"));
    });
  });

/**
 * Static-slot servers whose owning session is gone: `every-plugin-static`
 * processes reparented to launchd (ppid 1, or a dead parent) serving a dist
 * inside `configDir`. The registry pass misses these when the dead session's
 * entry was already cleaned up (#1917) — the cmdline is the only remaining
 * record of who they served.
 */
export const staticSlotOrphansOf = async (
  configDir: string,
  options?: { listProcessLines?: () => Promise<string[]>; pidAlive?: (pid: number) => boolean },
): Promise<StaticSlotOrphan[]> => {
  const root = resolve(configDir);
  const pidAlive = options?.pidAlive ?? isPidAlive;
  const raw = await (options?.listProcessLines ?? listProcessLines)().catch(
    () => "" as string | string[],
  );
  const lines: string[] = typeof raw === "string" ? raw.split("\n") : Array.isArray(raw) ? raw : [];
  const orphans: StaticSlotOrphan[] = [];
  for (const line of lines) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const command = match[3];
    if (!command.includes("every-plugin-static.mjs")) continue;
    if (ppid > 1 && pidAlive(ppid)) continue;
    const dir = /--dir\s+([^\s]+)/.exec(command)?.[1];
    if (!dir) continue;
    const resolvedDir = resolve(dir);
    if (resolvedDir !== root && !resolvedDir.startsWith(`${root}/`)) continue;
    const port = /--port\s+(\d+)/.exec(command)?.[1];
    orphans.push({
      pid,
      dir: resolvedDir,
      ...(port !== undefined ? { port: Number(port) } : {}),
      command,
    });
  }
  return orphans;
};

/**
 * The one reap-and-report step every caller shares (#1917): find the
 * workspace's orphaned static-slot servers, kill each tree, and return the
 * reaped orphans for the caller's report.
 */
export const reapStaticSlotOrphans = async (
  configDir: string,
  options?: { listProcessLines?: () => Promise<string[]>; pidAlive?: (pid: number) => boolean },
): Promise<StaticSlotOrphan[]> => {
  const orphans = await staticSlotOrphansOf(configDir, options);
  for (const orphan of orphans) {
    reapTree(orphan.pid);
  }
  return orphans;
};
