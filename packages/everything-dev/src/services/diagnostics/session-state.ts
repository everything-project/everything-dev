import { basename, resolve } from "node:path";
import { isEntryLive, type PidEntry, readRegistry } from "../processes/registry";

/**
 * The live dev session as data: one reader over the process registry
 * (ADR 0080 L1). Consumers — `bos doctor`, `bos compose status`, the
 * origin resolver — never touch the registry directly.
 */

export interface SessionUnit {
  readonly name: string;
  readonly port: number;
  readonly ready: boolean;
}

export interface SessionState {
  readonly live: boolean;
  readonly pid?: number;
  readonly startedAt?: number;
  readonly uptimeMs?: number;
  readonly ready?: boolean;
  /** The document origin — the host port, not the ui dev server. */
  readonly hostOrigin?: string;
  readonly units: readonly SessionUnit[];
}

const PORT_ORDER = ["host", "api", "auth", "ui"] as const;

const unitRank = (name: string): number => {
  const at = (PORT_ORDER as readonly string[]).indexOf(name);
  return at === -1 ? PORT_ORDER.length : at;
};

function sessionOf(entry: PidEntry, now: number): SessionState {
  const units = Object.entries(entry.ports)
    .map(([name, port]) => ({ name, port, ready: entry.ready ?? false }))
    .sort((a, b) => unitRank(a.name) - unitRank(b.name) || a.name.localeCompare(b.name));
  const hostPort = entry.ports.host;
  return {
    live: true,
    pid: entry.pid,
    startedAt: entry.startedAt,
    uptimeMs: now - entry.startedAt,
    ready: entry.ready ?? false,
    ...(hostPort !== undefined ? { hostOrigin: `http://localhost:${hostPort}` } : {}),
    units,
  };
}

export function sessionState(projectDir: string): SessionState {
  const dir = resolve(projectDir);
  const now = Date.now();
  const mine = readRegistry()
    .filter((entry) => entry.configDir === dir && entry.leaseKey === undefined)
    .filter((entry) => isEntryLive(entry))
    .sort((a, b) => b.startedAt - a.startedAt);
  const entry = mine[0];
  return entry ? sessionOf(entry, now) : { live: false, units: [] };
}

/** The project directory a registry entry belongs to ("elliotBraem/ejlbraem.com"). */
export function registryConfigDir(entry: PidEntry): string {
  return basename(entry.configDir);
}
