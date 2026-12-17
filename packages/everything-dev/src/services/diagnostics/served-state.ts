import type { VersionPayload } from "../../ui/inspect";
import {
  type ComposeSlot,
  composeStatusVerdict,
  pairSlots,
  type VersionSnapshot,
} from "../compose/report";
import type { CompositionLockfile } from "../lockfile/schema";

/**
 * The one reader for the served state of an origin (ADR 0080 L1): the
 * version-wire fetch, the lock pairing, and the drift verdict. `compose
 * status`, `bos doctor`, and the promote probe resolve served state here.
 */

const DEFAULT_TIMEOUT_MS = 5_000;

export type ServedState =
  | {
      readonly reachable: true;
      readonly origin: string;
      readonly version: VersionPayload & VersionSnapshot;
      readonly slots: readonly ComposeSlot[];
      readonly verdict: string;
    }
  | {
      readonly reachable: false;
      readonly origin: string;
      readonly detail: string;
    };

export async function servedState(
  origin: string,
  opts: {
    lock?: CompositionLockfile | null;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<ServedState> {
  const base = origin.replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/.well-known/version`, {
      signal: opts.signal ?? AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { reachable: false, origin: base, detail: `/.well-known/version → ${res.status}` };
    }
    const version = (await res.json()) as VersionPayload & VersionSnapshot;
    const lock = opts.lock ?? null;
    const slots = pairSlots(lock, version);
    return {
      reachable: true,
      origin: base,
      version,
      slots,
      verdict: composeStatusVerdict(slots, version, lock),
    };
  } catch (error) {
    return {
      reachable: false,
      origin: base,
      detail: `/.well-known/version unreachable — ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Probe helper kept apart so callers can distinguish fetch shape from reachability. */
export const fetchVersionWire = async (
  origin: string,
  timeoutMs: number,
): Promise<(VersionPayload & VersionSnapshot) | null> => {
  try {
    const res = await fetch(`${origin.replace(/\/+$/, "")}/.well-known/version`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as VersionPayload & VersionSnapshot;
  } catch {
    return null;
  }
};
