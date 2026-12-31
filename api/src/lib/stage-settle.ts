/**
 * Convergence for stage rows a crashed deploy left at `deploying` (#1950).
 *
 * The deploy route marks the row `deploying` before adapter work and settles
 * it after — but a hard process crash mid-deploy skips the settle, and the
 * row stays `deploying` forever. The read paths (the fleet list and the
 * single-stage status, both polled by the /deploys UI) converge such rows:
 * the substrate's observed state is the ground truth, so a row stuck past the
 * settle window settles to `deployed` when the stage is verifiably up and to
 * `error` when it never came up. In-flight deploys never exceed the window
 * (the health gate bounds adapter work well under it), so a live deploy's row
 * is never touched.
 *
 * The pass never fails: read and settle failures are logged and swallowed, so
 * a broken substrate degrades the fleet view's freshness, never its liveness.
 */
import { and, eq, lt } from "drizzle-orm";
import { Effect, Result } from "effect";
import { HostingAdapter } from "everything-dev/hosting";
import type { Database } from "../db/layer";
import { stageDeployments } from "../db/schema";

/** A row whose deploy started this long ago and never settled is stuck. */
export const STAGE_SETTLE_AFTER_MS = 15 * 60 * 1000;

export type StageSettleVerdict = "deployed" | "error";

export const decideStageSettle = (observed: { running: boolean }): StageSettleVerdict =>
  observed.running ? "deployed" : "error";

export interface StuckStageRow {
  readonly stage: string;
  readonly account: string;
  readonly gateway: string;
  readonly url: string | null;
}

/** The stuck-row seam: selection and persistence, so the convergence loop is
 * testable against an in-memory store and the drizzle details stay here. */
export interface StageRowStore {
  readonly stuck: Effect.Effect<StuckStageRow[], unknown>;
  readonly settle: (input: {
    stage: string;
    verdict: StageSettleVerdict;
    url?: string | undefined;
  }) => Effect.Effect<void, unknown>;
}

export const stageRowStore = (db: Database): StageRowStore => ({
  stuck: Effect.tryPromise({
    try: () =>
      db
        .select({
          stage: stageDeployments.stage,
          account: stageDeployments.account,
          gateway: stageDeployments.gateway,
          url: stageDeployments.url,
        })
        .from(stageDeployments)
        .where(
          and(
            eq(stageDeployments.lastStatus, "deploying"),
            lt(stageDeployments.lastDeployedAt, new Date(Date.now() - STAGE_SETTLE_AFTER_MS)),
          ),
        ),
    catch: (cause) =>
      new Error(
        `Failed to read stuck stage rows: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  }),
  settle: ({ stage, verdict, url }) =>
    Effect.tryPromise({
      try: () =>
        db
          .update(stageDeployments)
          .set({ lastStatus: verdict, url: url ?? null })
          .where(eq(stageDeployments.stage, stage)),
      catch: (cause) =>
        new Error(
          `Failed to settle stage ${stage}: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    }),
});

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const settleStuckStageDeployments = (options: {
  readonly store: StageRowStore;
  /** Rows the caller cannot see cost the pass nothing — convergence belongs
   * to whoever can observe the row. */
  readonly visible?: ((row: StuckStageRow) => boolean) | undefined;
}) =>
  Effect.gen(function* () {
    const stuck = yield* options.store.stuck;
    const rows = options.visible ? stuck.filter(options.visible) : stuck;
    if (rows.length === 0) return;

    const adapter = yield* HostingAdapter;
    for (const row of rows) {
      const observed = yield* Effect.result(adapter.current(row.stage));
      if (Result.isFailure(observed)) continue;
      const verdict = decideStageSettle(observed.success);
      const url =
        verdict === "deployed"
          ? (observed.success.url ?? row.url ?? undefined)
          : (row.url ?? undefined);
      yield* options.store.settle({ stage: row.stage, verdict, url }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(`[stage-settle] ${row.stage}: settle failed: ${describeError(error)}`),
        ),
        Effect.ignore,
      );
      yield* Effect.logInfo(
        `[stage-settle] ${row.stage} was stuck at deploying — settled to ${verdict} (substrate observed ${observed.success.running ? "running" : "down"})`,
      );
    }
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`[stage-settle] stuck-row read failed: ${describeError(error)}`),
    ),
    Effect.ignore,
  );
