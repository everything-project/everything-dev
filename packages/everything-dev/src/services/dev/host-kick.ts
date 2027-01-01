import { Effect } from "effect";
import { isPidAlive, readRegistry } from "../processes/registry";

export type KickOutcome =
  | { _tag: "Kicked" }
  /** No dev session for this workspace is alive — nothing to kick. */
  | { _tag: "NoHost" }
  /** A session answered but no armed watch took the kick — the poll floor
   * does the work (dev env, interval 0, failing streak). */
  | { _tag: "Unarmed" };

/**
 * The publish→host advisory kick (#1828): publish→serving is otherwise
 * floored at the 30s watch tick. After a confirmed publish, wake the running
 * dev host's snapshot watch for this workspace — advisory only: the kick
 * never carries bytes and never bypasses the watch's verification; every
 * non-kicked outcome just means the poll floor does the work.
 */
export const kickLocalDevHost = (configDir: string): Effect.Effect<KickOutcome> =>
  Effect.gen(function* () {
    const entry = yield* Effect.sync(() =>
      readRegistry().find((e) => e.configDir === configDir && isPidAlive(e.pid)),
    );
    const port = entry?.ports?.host;
    if (!port || port <= 0) return { _tag: "NoHost" } as KickOutcome;
    return yield* Effect.tryPromise(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/__bos/kick`, {
        method: "POST",
        signal: AbortSignal.timeout(2_000),
      });
      const body = (await response.json().catch(() => null)) as { kicked?: boolean } | null;
      if (response.ok && body?.kicked === true) return { _tag: "Kicked" } as KickOutcome;
      return { _tag: "Unarmed" } as KickOutcome;
    }).pipe(
      Effect.catch(() => Effect.succeed({ _tag: "Unarmed" } as KickOutcome)),
      Effect.timeout(3_000),
      Effect.catch(() => Effect.succeed({ _tag: "Unarmed" } as KickOutcome)),
    );
  });
