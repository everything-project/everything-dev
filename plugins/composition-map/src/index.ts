import { Effect, Layer } from "effect";
import { createPlugin } from "every-plugin";
import { z } from "zod";
import { contract } from "./contract";
import { ContextSchema } from "./lib/context";
import { CompositionMapClient, CompositionMapService } from "./service";

export default createPlugin({
  variables: z.object({}),

  secrets: z.object({}),

  context: ContextSchema,

  contract,

  initialize: () =>
    Effect.gen(function* () {
      yield* Effect.logInfo("[CompositionMap] Services Initialized");
      return Layer.succeed(CompositionMapClient, new CompositionMapService());
    }),

  createRouter: (builder) => ({
    ping: builder.ping.effect(function* () {
      const service = yield* CompositionMapClient;
      return yield* service.ping();
    }),
  }),
});
