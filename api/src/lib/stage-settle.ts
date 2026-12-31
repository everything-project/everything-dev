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
 */

import { and, eq, lt } from "drizzle-orm";
import { Effect, Result } from "effect";
import { HostingAdapter, type InstanceSnapshot } from "everything-dev/hosting";
import type { Database } from "../db/layer";
import { stageDeployments } from "../db/schema";

/** A row whose deploy started this long ago and never settled is stuck. */
export const STAGE_SETTLE_AFTER_MS = 15 * 60 * 1000;

export type StageSettleVerdict = "deployed" | "error";

export function decideStageSettle(observed: InstanceSnapshot): StageSettleVerdict | undefined {
  if (observed.running) return "deployed";
  return "error";
}

export const settleStuckStageDeployments = (db: Database) =>
  Effect.gen(function* () {
    const cutoff = new Date(Date.now() - STAGE_SETTLE_AFTER_MS);
    const stuck = yield* Effect.tryPromise({
      try: () =>
        db
          .select()
          .from(stageDeployments)
          .where(
            and(
              eq(stageDeployments.lastStatus, "deploying"),
              lt(stageDeployments.lastDeployedAt, cutoff),
            ),
          ),
      catch: (cause) =>
        new Error(
          `Failed to read stuck stage rows: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    });
    if (stuck.length === 0) return;

    const adapter = yield* HostingAdapter;
    for (const row of stuck) {
      const observed = yield* Effect.result(adapter.current(row.stage));
      if (Result.isFailure(observed)) continue;
      const verdict = decideStageSettle(observed.success);
      if (verdict === undefined) continue;
      const url =
        verdict === "deployed"
          ? (observed.success.url ?? row.url ?? undefined)
          : (row.url ?? undefined);
      yield* Effect.tryPromise({
        try: () =>
          db
            .update(stageDeployments)
            .set({ lastStatus: verdict, url: url ?? null })
            .where(eq(stageDeployments.stage, row.stage)),
        catch: (cause) =>
          new Error(
            `Failed to settle stage ${row.stage}: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
      }).pipe(Effect.ignore);
      yield* Effect.logInfo(
        `[stage-settle] ${row.stage} was stuck at deploying — settled to ${verdict} (substrate observed ${observed.success.running ? "running" : "down"})`,
      );
    }
  }).pipe(Effect.ignore);
