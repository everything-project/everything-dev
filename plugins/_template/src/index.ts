import { MemoryPublisher } from "@orpc/publisher/memory";
import { getEventMeta, type Implementer, implement, ORPCError } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { Clock, Context, DateTime, Effect, Layer } from "effect";
import { Plugin } from "every-plugin";
import { pgliteDefaultUrlForSlug, workspaceIdentityFromModuleUrl } from "everything-dev/db";
import { z } from "zod";
import { contract } from "./contract";
import { DatabaseTag, database } from "./db/database";
import { ContextSchema } from "./lib/context";
import { TemplateService } from "./service";
import { ThingsService } from "./services/things";

const TEMPLATE_PGLITE_DEFAULT = pgliteDefaultUrlForSlug(
  workspaceIdentityFromModuleUrl(import.meta.url).slug,
);

type TemplateEvents = {
  "background-updates": {
    id: string;
    index: number;
    timestamp: number;
  };
  "thing-updates": {
    thingId: string;
    type: string;
    action: string;
    timestamp: string;
  };
};

const builder: Implementer<
  typeof contract,
  z.infer<typeof ContextSchema> & WithEffectContext<any>
> = implement(contract).$context<z.infer<typeof ContextSchema> & WithEffectContext<any>>();

export default Plugin(
  "template",
  {
    variables: z.object({
      baseUrl: z.url().default("https://api.example.com"),
      timeout: z.number().min(1000).max(60000).default(10000),
      backgroundEnabled: z.boolean().default(false),
      backgroundIntervalMs: z.number().min(50).max(60000).default(30000),
    }),

    secrets: z.object({
      TEMPLATE_API_KEY: z
        .string()
        .min(1, "TEMPLATE_API_KEY is required")
        .default("template-dev-key"),
      TEMPLATE_DATABASE_URL: z.string().default(TEMPLATE_PGLITE_DEFAULT),
    }),

    context: ContextSchema,

    contract,

    database,
  },
  (config) =>
    Effect.gen(function* () {
      const apiClient = new TemplateService(
        config.variables.baseUrl,
        config.secrets.TEMPLATE_API_KEY,
        config.variables.timeout,
      );

      yield* apiClient.ping;

      const things = Context.get(
        yield* Layer.build(
          ThingsService.Live.pipe(
            Layer.provide(Layer.succeed(DatabaseTag, yield* database.Database)),
          ),
        ),
        ThingsService,
      );

      const publisher = new MemoryPublisher<TemplateEvents>({
        resume: { enabled: true, ttl: 60 * 2 * 1000 },
      });

      if (config.variables.backgroundEnabled) {
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            let i = 0;
            while (true) {
              i++;
              const event = {
                id: `bg-${i}`,
                index: i,
                timestamp: yield* Clock.currentTimeMillis,
              };

              yield* Effect.tryPromise(() => publisher.publish("background-updates", event)).pipe(
                Effect.catch((error) =>
                  Effect.logWarning(`[TemplatePlugin] Publish failed for event ${i}:`, error).pipe(
                    Effect.andThen(Effect.void),
                  ),
                ),
              );

              yield* Effect.sleep(`${config.variables.backgroundIntervalMs} millis`);
            }
          }),
        );
      }

      const publishThingEvent = (thing: { thingId: string; type: string }, action: string) =>
        Effect.gen(function* () {
          const timestamp = DateTime.formatIso(yield* DateTime.now);
          yield* Effect.promise(() =>
            publisher.publish("thing-updates", {
              thingId: thing.thingId,
              type: thing.type,
              action,
              timestamp,
            }),
          );
        });

      return {
        rpc: {
          getById: builder.getById.effect(function* ({ input, context, errors }) {
            if (!context.userId) {
              return yield* Effect.fail(errors.UNAUTHORIZED({ message: "User ID required" }));
            }
            const item = yield* apiClient.getById(input.id).pipe(
              Effect.mapError((error) =>
                error.message.includes("Item not found")
                  ? errors.NOT_FOUND({
                      message: `Failed to fetch item: ${error.message}`,
                    })
                  : new ORPCError("INTERNAL_SERVER_ERROR", {
                      message: error.message,
                    }),
              ),
            );
            return { item, userId: context.userId };
          }),

          search: builder.search.handler(async function* ({ input }) {
            const generator = apiClient.search(input.query, input.limit);
            for await (const result of generator) {
              yield result;
            }
          }),

          ping: builder.ping.effect(function* () {
            return yield* apiClient.ping;
          }),

          listenBackground: builder.listenBackground.handler(async function* ({
            input,
            signal,
            lastEventId,
          }) {
            let count = 0;
            const maxResults = input.maxResults;
            const iterator = publisher.subscribe("background-updates", {
              signal,
              lastEventId,
            });

            for await (const event of iterator) {
              if (maxResults && count >= maxResults) break;

              const meta = getEventMeta(event);
              if (meta?.id) {
                yield event;
                count++;
              }
            }
          }),

          enqueueBackground: builder.enqueueBackground.effect(function* ({ input }) {
            const event = {
              id: input.id || `manual-${yield* Clock.currentTimeMillis}`,
              index: -1,
              timestamp: yield* Clock.currentTimeMillis,
            };

            yield* Effect.promise(() => publisher.publish("background-updates", event));
            return { ok: true as const };
          }),

          createThing: builder.createThing.effect(function* ({ input, context, errors }) {
            if (!context.userId) return yield* Effect.fail(errors.UNAUTHORIZED());
            const thing = yield* things.createThing(input.thingId, input.payload);
            yield* publishThingEvent(thing, thing.action);
            return thing;
          }),

          getThing: builder.getThing.effect(function* ({ input }) {
            return yield* things.getThing(input.thingId);
          }),

          listThings: builder.listThings.effect(function* ({ input }) {
            return yield* things.listThings(input);
          }),

          subscribeThings: builder.subscribeThings.handler(async function* ({
            input,
            signal,
            lastEventId,
          }) {
            const iterator = publisher.subscribe("thing-updates", {
              signal,
              lastEventId,
            });

            for await (const event of iterator) {
              if (input.thingId && event.thingId !== input.thingId) continue;
              if (input.type && event.type !== input.type) continue;
              if (input.action && event.action !== input.action) continue;
              yield event;
            }
          }),

          deleteThing: builder.deleteThing.effect(function* ({ input, context, errors }) {
            if (!context.userId) return yield* Effect.fail(errors.UNAUTHORIZED());
            const thing = yield* things.getThing(input.thingId);
            const result = yield* things.deleteThing(input.thingId);
            yield* publishThingEvent(thing, `${thing.type}.deleted`);
            return result;
          }),

          testError: builder.testError.effect(function* ({ input, errors }) {
            switch (input.kind) {
              case "unauthorized":
                return yield* Effect.fail(
                  errors.UNAUTHORIZED({ message: "test unauthorized error" }),
                );
              case "forbidden":
                return yield* Effect.fail(errors.FORBIDDEN({ message: "test forbidden error" }));
              case "not_found":
                return yield* Effect.fail(errors.NOT_FOUND({ message: "test not found error" }));
              case "conflict":
                return yield* Effect.fail(errors.CONFLICT({ message: "test conflict error" }));
              case "bad_request":
                return yield* Effect.fail(
                  errors.BAD_REQUEST({ message: "test bad request error" }),
                );
              default:
                return yield* Effect.fail(
                  new ORPCError("INTERNAL_SERVER_ERROR", {
                    message: "test internal server error",
                  }),
                );
            }
          }),
        },
      };
    }),
);
