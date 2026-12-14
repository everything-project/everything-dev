import { type Implementer, implement, ORPCError } from "@orpc/server";
import { Context, Effect, Layer } from "effect";
import "@orpc/experimental-effect/extensions/effect";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { Plugin } from "every-plugin";
import { z } from "zod";
import { contract } from "./contract";
import { DatabaseTag, database } from "./db/database";
import { ContextSchema } from "./lib/context";
import { VoteService, VoteServiceLive } from "./services/votes";

const builder: Implementer<
  typeof contract,
  z.infer<typeof ContextSchema> & WithEffectContext<any>
> = implement(contract).$context<z.infer<typeof ContextSchema> & WithEffectContext<any>>();

export default Plugin(
  "votes",
  {
    variables: z.object({}),
    secrets: z.object({
      VOTES_DATABASE_URL: z.string().default("pglite:.bos/db/votes"),
    }),
    context: ContextSchema,
    contract,
    database,
  },
  (_config) =>
    Effect.gen(function* () {
      const voteService = Context.get(
        yield* Layer.build(
          VoteServiceLive.pipe(Layer.provide(Layer.succeed(DatabaseTag, yield* database.Database))),
        ),
        VoteService,
      );

      const requireAuth = builder.middleware(async ({ context, next }) => {
        if (!context.user || !context.userId) {
          throw new ORPCError("UNAUTHORIZED", { message: "Authentication required" });
        }
        return next({ context });
      });

      return {
        rpc: {
          upvote: builder.upvote.use(requireAuth).handler(async ({ input, context }) => {
            return await voteService.upvote(input.entityId, context.userId!);
          }),
          downvote: builder.downvote.use(requireAuth).handler(async ({ input, context }) => {
            return await voteService.downvote(input.entityId, context.userId!);
          }),
          getUpvoteCount: builder.getUpvoteCount.handler(async ({ input }) => {
            return await voteService.getUpvoteCount(input.entityId);
          }),
          getUserVote: builder.getUserVote.use(requireAuth).handler(async ({ input, context }) => {
            return await voteService.getUserVote(input.entityId, context.userId!);
          }),
          getUserVotes: builder.getUserVotes
            .use(requireAuth)
            .handler(async ({ input, context }) => {
              return await voteService.getUserVotes(input.entityIds, context.userId!);
            }),
          getUpvoteCounts: builder.getUpvoteCounts.handler(async ({ input }) => {
            return await voteService.getUpvoteCounts(input.entityIds);
          }),
          getUpvoteFeed: builder.getUpvoteFeed.use(requireAuth).handler(async ({ input }) => {
            return await voteService.getUpvoteFeed(input.limit, input.cursor);
          }),
          subscribe: builder.subscribe.handler(async function* ({ signal, lastEventId }) {
            const iterator = voteService.publisher.subscribe("vote", { signal, lastEventId });
            for await (const event of iterator) {
              yield event;
            }
          }),
        },
      };
    }),
);
