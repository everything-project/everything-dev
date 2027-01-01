import { Effect } from "effect";
import { isPidAlive, readRegistry } from "../processes/registry";

/**
 * The publish→host advisory kick (#1828): publish→serving is otherwise
 * floored at the 30s watch tick. After a confirmed publish, wake the running
 * dev host's snapshot watch for this workspace — advisory only: the kick
 * never carries bytes and never bypasses the watch's verification; a dead
 * or unresponsive host just keeps the poll floor (the kick is a latency
 * optimization, not a correctness surface).
 */
export const kickLocalDevHost = (configDir: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const entry = readRegistry().find((e) => e.configDir === configDir && isPidAlive(e.pid));
    const port = entry?.ports?.host;
    if (!port || port <= 0) return false;
    return yield* Effect.tryPromise(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/__bos/kick`, {
        method: "POST",
        signal: AbortSignal.timeout(1_000),
      });
      return response.ok;
    }).pipe(
      Effect.catch(() => Effect.succeed(false)),
      Effect.timeout(2_000),
      Effect.catch(() => Effect.succeed(false)),
    );
  });
