import { createServer } from "node:net";
import { Context, Data, Effect, Layer } from "effect";
import { claimedPorts } from "../services/processes/registry";

const PROBE_TIMEOUT_MS = 250;
const MAX_PORT_SCAN_STEPS = 1000;
const PARALLEL_PROBE_WINDOW = 8;
const BLOCK_STEP = 100;

export { DEFAULT_HOST_PORT } from "./ports-constants";

type PortBudget = { min: number; max: number };

export class PortAllocationError extends Data.TaggedError("PortAllocationError")<{
  preferred: number;
  budget?: PortBudget;
  cause?: unknown;
}> {}

export interface PortBlockEntry {
  key: string;
  preferred: number;
  pinned: boolean;
}

export interface PortBlockRequest {
  base: number;
  step?: number;
  entries: PortBlockEntry[];
}

interface PortBlockAllocation {
  base: number;
  ports: Record<string, number>;
  conflicts: Array<{ key: string; port: number; claimed: boolean }>;
}

export class PortAllocator extends Context.Service<
  PortAllocator,
  {
    pickAvailable: (
      preferred: number,
      budget?: PortBudget,
    ) => Effect.Effect<number, PortAllocationError>;
    acquireBlock: (
      request: PortBlockRequest,
    ) => Effect.Effect<PortBlockAllocation, PortAllocationError>;
  }
>()("PortAllocator") {}

const scheduleTimeout = (ms: number, fn: () => void): ReturnType<typeof setTimeout> =>
  setTimeout(fn, ms);

type PortStackState = "free" | "occupied" | "unavailable";

interface PortBindProbe {
  bindable: boolean;
  stacks: Record<"ipv6" | "ipv4", PortStackState>;
}

const UNAVAILABLE_STACK_CODES = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT", "ENOPROTOOPT"]);

const classifyBindError = (cause: NodeJS.ErrnoException): PortStackState =>
  cause.code !== undefined && UNAVAILABLE_STACK_CODES.has(cause.code) ? "unavailable" : "occupied";

const closeProbeServer = (server: ReturnType<typeof createServer>): void => {
  try {
    server.close();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") throw cause;
  }
};

const probeStack = (port: number, host: string): Effect.Effect<PortStackState> =>
  Effect.callback((resume) => {
    const server = createServer();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (state: PortStackState) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resume(Effect.succeed(state));
    };

    server.once("listening", () => {
      server.close(() => finish("free"));
    });

    server.once("error", (cause) => {
      finish(classifyBindError(cause as NodeJS.ErrnoException));
    });

    server.listen(port, host);

    timer = scheduleTimeout(PROBE_TIMEOUT_MS, () => {
      server.removeAllListeners();
      closeProbeServer(server);
      finish("occupied");
    });
  });

export function probePortBindable(port: number): Effect.Effect<PortBindProbe> {
  return Effect.gen(function* () {
    const stacks = {
      ipv6: yield* probeStack(port, "::1"),
      ipv4: yield* probeStack(port, "127.0.0.1"),
    };
    return {
      bindable: stacks.ipv4 === "free" && (stacks.ipv6 === "free" || stacks.ipv6 === "unavailable"),
      stacks,
    };
  });
}

const heldStacks = (probe: PortBindProbe): string =>
  (Object.entries(probe.stacks) as Array<[string, PortStackState]>)
    .filter(([, state]) => state === "occupied")
    .map(([stack]) => stack)
    .join(" and ") || "an unknown stack";

function pickAvailablePort(
  preferred: number,
  usedPorts: Set<number>,
  budget?: PortBudget,
): Effect.Effect<number, PortAllocationError> {
  return Effect.gen(function* () {
    const within = (candidate: number): boolean =>
      !budget || (candidate >= budget.min && candidate <= budget.max);

    let port = preferred;
    if (!within(port)) {
      port = budget ? budget.min : port;
    }

    const ceiling = budget ? budget.max + 1 : Number.MAX_SAFE_INTEGER;
    let steps = 0;

    const fail = () =>
      Effect.fail(
        new PortAllocationError({
          preferred,
          budget,
          cause: budget
            ? `No free port in budget [${budget.min}, ${budget.max}] starting from ${preferred}`
            : `No free port found starting from ${preferred} within ${MAX_PORT_SCAN_STEPS} steps`,
        }),
      );

    while (true) {
      if (port >= ceiling || steps > MAX_PORT_SCAN_STEPS) {
        return yield* fail();
      }

      const candidates: number[] = [];
      for (let i = 0; i < PARALLEL_PROBE_WINDOW && port + i < ceiling; i++) {
        const candidate = port + i;
        if (!usedPorts.has(candidate)) {
          candidates.push(candidate);
        }
      }

      if (candidates.length === 0) {
        port += PARALLEL_PROBE_WINDOW;
        steps += PARALLEL_PROBE_WINDOW;
        continue;
      }

      const results = yield* Effect.forEach(
        candidates,
        (c) =>
          probePortBindable(c).pipe(Effect.map((probe) => ({ port: c, bindable: probe.bindable }))),
        { concurrency: "unbounded" },
      );

      const firstFree = results.find((r) => r.bindable);
      if (firstFree) {
        usedPorts.add(firstFree.port);
        return firstFree.port;
      }

      port += PARALLEL_PROBE_WINDOW;
      steps += PARALLEL_PROBE_WINDOW;
    }
  });
}

export const PortAllocatorLive: Layer.Layer<PortAllocator> = Layer.sync(PortAllocator, () => {
  const usedPorts = claimedPorts();
  return {
    pickAvailable: (preferred, budget) => pickAvailablePort(preferred, usedPorts, budget),
    acquireBlock: (request) => acquireBlockPort(request, usedPorts),
  };
});

// acquireBlockPort validates and acquires a whole port block atomically:
// every entry is kernel-probed before any is yielded; on any conflict the
// entire block steps (base += step) and retries. Pinned entries (explicit
// CLI flags) are absolute — an actual listener on one fails loudly instead
// of silently drifting a port the user named. Unpinned entries are
// kernel-trusted (#1337): a registry claim whose port the kernel reports
// free is stale (dead session, PID reuse) and is reconciled in place, while
// a kernel-occupied port moves the block whether or not a claim names it.
function acquireBlockPort(
  request: PortBlockRequest,
  usedPorts: Set<number>,
): Effect.Effect<PortBlockAllocation, PortAllocationError> {
  const step = request.step ?? BLOCK_STEP;
  const fail = (cause: string) =>
    Effect.fail(
      new PortAllocationError({
        preferred: request.base,
        cause,
      }),
    );

  return Effect.gen(function* () {
    let base = request.base;
    let steps = 0;
    let firstConflicts: PortBlockAllocation["conflicts"] = [];
    while (steps <= MAX_PORT_SCAN_STEPS) {
      const shift = base - request.base;
      const candidates = request.entries.map((entry) => ({
        ...entry,
        port: entry.pinned ? entry.preferred : entry.preferred + shift,
      }));

      let pinnedHeld: { entry: (typeof candidates)[number]; probe: PortBindProbe } | undefined;
      for (const candidate of candidates.filter((c) => c.pinned)) {
        const probe = yield* probePortBindable(candidate.port);
        if (!probe.bindable) {
          pinnedHeld = { entry: candidate, probe };
          break;
        }
        usedPorts.delete(candidate.port);
      }
      if (pinnedHeld) {
        return yield* fail(
          `explicitly-requested port ${pinnedHeld.entry.port} (${pinnedHeld.entry.key}) is occupied by a listener on ${heldStacks(pinnedHeld.probe)}`,
        );
      }

      const unpinned = candidates.filter((c) => !c.pinned);
      const probed = yield* Effect.forEach(
        unpinned,
        (c) => probePortBindable(c.port).pipe(Effect.map((probe) => ({ ...c, probe }))),
        { concurrency: "unbounded" },
      );
      const conflicts: PortBlockAllocation["conflicts"] = [];
      for (const entry of probed) {
        if (entry.probe.bindable) {
          usedPorts.delete(entry.port);
          continue;
        }
        conflicts.push({ key: entry.key, port: entry.port, claimed: usedPorts.has(entry.port) });
      }
      if (shift === 0) {
        firstConflicts = conflicts;
      }
      if (conflicts.length === 0) {
        for (const candidate of candidates) usedPorts.add(candidate.port);
        return {
          base,
          ports: Object.fromEntries(candidates.map((c) => [c.key, c.port])),
          conflicts: firstConflicts,
        };
      }

      base += step;
      steps += 1;
    }
    return yield* fail(
      `no free port block within ${MAX_PORT_SCAN_STEPS} steps of base ${request.base} (step ${step})`,
    );
  });
}
