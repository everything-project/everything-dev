import type { BuildJob, BuildJobState } from "./build-orchestrator";

/**
 * Build events (ADR 0079 ticket 13) — a presentation transport over the
 * jobs table, never a parallel event store: every event derives from job
 * state, so a missed event is recoverable by re-deriving from the current
 * state, and reconnecting with a cursor resumes without gaps. The SSE route
 * streams what this module derives; the queue stays Postgres + poller.
 */

export type BuildEventType = "enqueued" | "leased" | "log-chunk" | "result" | "failed";

export type BuildEvent =
  | { readonly type: "enqueued"; readonly state: "queued" }
  | { readonly type: "leased"; readonly state: "running" }
  | { readonly type: "log-chunk"; readonly ref: string }
  | { readonly type: "result"; readonly resultRef: string }
  | { readonly type: "failed"; readonly error: string };

/** Monotonic event cursor — an index into the job's derived history. */
export type BuildEventCursor = string;

const TERMINAL_INDEX = 4;

/**
 * The event's derived position in the job's history. Events derive from
 * state; `log-chunk` events (ticket 11's live tail) share the slot between
 * leased and terminal — before a builder exists there are none, so nothing
 * occupies indices 3+ except the terminal event at TERMINAL_INDEX.
 */
export const stateIndex = (state: BuildJobState): number => {
  switch (state) {
    case "queued":
      return 1;
    case "running":
      return 2;
    default:
      return TERMINAL_INDEX;
  }
};

const eventAtIndex = (job: BuildJob, index: number): BuildEvent | undefined => {
  switch (index) {
    case 1:
      return { type: "enqueued", state: "queued" };
    case 2:
      return { type: "leased", state: "running" };
    case TERMINAL_INDEX:
      return job.state === "succeeded"
        ? job.resultRef
          ? { type: "result", resultRef: job.resultRef }
          : undefined
        : { type: "failed", error: job.error ?? "the build failed" };
    default:
      return undefined;
  }
};

export interface BuildEventFrame {
  /** The event's cursor — the SSE envelope's id, echoed on reconnect. */
  readonly id: BuildEventCursor;
  readonly event: BuildEvent;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Derive the event stream for one job. Replays every derived event after
 * `cursor` (so a reconnect resumes without gaps), then follows the job's
 * state until it reaches a terminal event and closes. A cursor at or past
 * the terminal index closes immediately — the consumer already holds it.
 * `readJob` returning undefined (job deleted) closes the stream.
 *
 * The wake is a short poll over the jobs table. The `LISTEN/NOTIFY` hint
 * (`build_jobs_events`, keyed by job id) is recorded for the shared Postgres
 * data plane (#1233) — the migration splitter can't carry a plpgsql trigger
 * body, and the poll keeps wake latency bounded meanwhile. The channel is
 * never the source of truth: events derive from state.
 */
export async function* buildEventStream(
  job: BuildJob,
  options: {
    readonly cursor?: string | undefined;
    readonly pollMs?: number | undefined;
    readonly readJob: () => Promise<BuildJob | undefined>;
  },
): AsyncGenerator<BuildEventFrame> {
  const pollMs = options.pollMs ?? 500;
  let lastIndex = options.cursor ? Number.parseInt(options.cursor, 10) : 0;
  if (!Number.isFinite(lastIndex) || lastIndex < 0) lastIndex = 0;

  let current = job;

  while (true) {
    const target = stateIndex(current.state);
    while (lastIndex < target) {
      lastIndex += 1;
      const event = eventAtIndex(current, lastIndex);
      if (event) yield { id: String(lastIndex), event };
    }
    if (target >= TERMINAL_INDEX) return;
    await sleep(pollMs);
    const next = await options.readJob();
    if (!next) return;
    current = next;
  }
}
