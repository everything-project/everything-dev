import "@orpc/experimental-effect/extensions/effect";
import { Context, Effect, Layer } from "effect";
import { implement } from "@orpc/server";
import { contract } from "./contract";
import { SearchIndex, SearchIndexLive } from "./service";

/**
 * The module's unit — the ADR 0078 shape in miniature: the export is a
 * program; the program builds the unit's services and returns the wire
 * surface. No host, no locator, no optional sibling.
 */
export const unit = Effect.gen(function* () {
  const index = Context.get(yield* Layer.build(SearchIndexLive), SearchIndex);
  const builder = implement(contract);

  return {
    rpc: {
      query: builder.query.effect(function* ({ input, errors }) {
        return yield* index.query(input).pipe(
          Effect.catchTag("QUOTA_EXCEEDED", (e) =>
            Effect.fail(
              errors.QUOTA_EXCEEDED({
                message: `query budget exhausted (${e.used}/${e.limit})`,
              }),
            ),
          ),
        );
      }),
      stats: builder.stats.effect(function* () {
        return yield* index.stats;
      }),
    },
  };
});
