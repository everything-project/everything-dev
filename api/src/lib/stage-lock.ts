import { sql } from "drizzle-orm";
import { Effect } from "effect";
import type { Database } from "@/db/layer";

/**
 * A per-stage advisory lock over the api shell's database (#1233): the
 * reconciler tick and an operator's console deploy racing the same stage
 * would interleave alchemy state writes. `pg_advisory_xact_lock` is held for
 * the transaction that runs the wrapped effect, so a second entrant waits
 * instead of interleaving.
 */
export const withStageLock = <A, E>(
  db: Database,
  stage: { account: string; gateway: string; stage?: string | undefined },
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E | Error> =>
  Effect.tryPromise({
    try: () =>
      db.transaction(async (tx) => {
        const key = [stage.account, stage.gateway, stage.stage ?? ""].join("/");
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
        return await Effect.runPromise(effect);
      }),
    catch: (cause) =>
      new Error(
        `The stage lock for ${stage.account}/${stage.gateway}/${stage.stage ?? ""} failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      ),
  });
