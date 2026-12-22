import { Schema } from "effect";

export const PhaseTimingSchema = Schema.Struct({
  name: Schema.String,
  durationMs: Schema.Finite,
});

export type PhaseTiming = (typeof PhaseTimingSchema)["Type"];

export function formatDuration(durationMs: number): string {
  if (durationMs < 1000) {
    return `${durationMs}ms`;
  }

  if (durationMs < 60_000) {
    const seconds = durationMs / 1000;
    return `${seconds.toFixed(seconds >= 10 ? 0 : 1)}s`;
  }

  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

import * as p from "@clack/prompts";

export interface PhaseSpinner {
  start(label?: string): void;
  message(label: string): void;
  stop(message?: string): void;
}

/**
 * Clack spinner on a TTY; one plain line per phase transition otherwise —
 * captured (agent, CI) output gets phase changes, never animation frames. The
 * static branch also serves `--log-level info`: nothing hides behind a
 * collapsing line when the operator asked to see everything.
 *
 * Static lines go to stderr, the way `cargo` and `docker build` treat build
 * progress: stdout is reserved for a command's result, so a document printed
 * there (`bos dev --plan`) is the only thing a pipe or agent has to parse.
 */
export function phaseSpinner(startLabel: string, options?: { static?: boolean }): PhaseSpinner {
  if (process.stdout.isTTY && !options?.static) {
    const spinner = p.spinner();
    spinner.start(startLabel);
    return spinner;
  }
  let last: string | undefined;
  return {
    start: (label) => {
      if (label) console.error(label);
    },
    message: (label) => {
      if (label === last) return;
      console.error(label);
      last = label;
    },
    stop: (message) => {
      if (message) console.error(message);
    },
  };
}

const PHASE_LABELS: Record<string, string> = {
  "parent config": "Fetching parent config...",
  "platform manifest": "Resolving platform manifest...",
  "source release check": "Checking source release...",
  "template source": "Resolving template source...",
  "scaffold project": "Creating project scaffold...",
  "copy files": "Copying template files...",
  "personalize config": "Personalizing config...",
  "authored config form": "Writing the authored config...",
  "prune unused ui files": "Pruning unused ui files...",
  "write snapshot": "Writing snapshot...",
  "personalize agents": "Personalizing AGENTS.md...",
  "sync shared deps": "Syncing shared dependencies...",
  "resolve config": "Resolving config...",
  "generate env": "Generating environment config...",
  "create env file": "Creating .env file...",
  "install dependencies": "Installing dependencies...",
  "approve pnpm permissions": "Approving pnpm permissions...",
  "generate types": "Generating types...",
  "generate migrations": "Generating database migrations...",
  "generate code artifacts": "Generating code artifacts...",
  "write lockfile": "Writing composition lockfile...",
};

/** The human label for a phase name — the canonical map every phase emitter shares. */
export function phaseLabel(name: string): string {
  return PHASE_LABELS[name] ?? name;
}

export async function timePhase<T>(
  timings: PhaseTiming[],
  name: string,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    return await fn();
  } finally {
    timings.push({ name, durationMs: Date.now() - startedAt });
  }
}

export function sumPhaseDurations(timings: PhaseTiming[]): number {
  return timings.reduce((total, timing) => total + timing.durationMs, 0);
}
