import { Effect } from "effect";
import { serveModule, sha256 } from "@every/standalone";
import { CONTRACT_FINGERPRINT } from "./contract";
import { unit } from "./index";

/**
 * The publisher-side boot — the "hosted deployment" of the search module.
 * In production this is `every-plugin/program`'s run() driven by the train;
 * the placement is the publisher's own gateway.
 */
export const bootSearch = (options: {
  port?: number;
  fingerprint?: string;
}): Promise<{ url: string; port: number; close: () => Promise<void> }> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const exports = yield* unit;
        const server = yield* Effect.promise(() =>
          serveModule({
            router: exports.rpc,
            contractHash: sha256(options.fingerprint ?? CONTRACT_FINGERPRINT),
            port: options.port ?? 0,
          }),
        );
        console.log(`[search] serving on ${server.url}`);
        return server;
      }),
    ),
  );
