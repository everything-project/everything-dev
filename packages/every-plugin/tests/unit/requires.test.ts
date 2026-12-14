import { Context, Effect, type Scope } from "effect";
import "@orpc/openapi/extensions/route";
import { oc } from "@orpc/contract";
import { implement } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginRuntime } from "../../src/runtime";
import { Plugin, type UnitClientOf } from "../../src/unit";

// ── provider unit ──

const greeterContract = oc.router({
  greet: oc
    .route({ method: "POST", path: "/greet" })
    .input(z.object({ name: z.string().min(1) }))
    .output(z.object({ message: z.string() })),
});

const greeterVariables = z.object({});
const greeterSecrets = z.object({});

const greeterBuilder = implement(greeterContract).$context<WithEffectContext<any>>();

const GreeterPlugin = Plugin(
  "greeter",
  { variables: greeterVariables, secrets: greeterSecrets, contract: greeterContract },
  Effect.succeed({
    rpc: {
      greet: greeterBuilder.greet.handler(async ({ input }) => ({
        message: `hello ${input.name}`,
      })),
    },
  }),
);

// ── consumer unit: requires the greeter ──

const consumerVariables = z.object({});
const consumerSecrets = z.object({});

const consumerContract = oc.router({
  hello: oc
    .route({ method: "POST", path: "/hello" })
    .input(z.object({ name: z.string() }))
    .output(z.object({ message: z.string() })),
});

const consumerBuilder = implement(consumerContract).$context<WithEffectContext<any>>();

class Greeter extends Context.Service<Greeter, UnitClientOf<typeof greeterContract>>()(
  "test/requires/Greeter",
) {}

const ConsumerPlugin = Plugin(
  "consumer",
  {
    variables: consumerVariables,
    secrets: consumerSecrets,
    context: undefined,
    contract: consumerContract,
    requires: { greeter: Greeter },
  },
  (config) =>
    Effect.gen(function* () {
      const greeter = yield* Greeter;
      void config;

      return {
        rpc: {
          hello: consumerBuilder.hello.effect(function* ({ input }) {
            return yield* greeter.greet({ name: input.name });
          }),
        },
      };
    }) as unknown as Effect.Effect<
      { rpc: Record<string, unknown> },
      unknown,
      Scope.Scope | Context.Key<any, any>
    >,
);

describe("the requires bridge — a unit consuming a sibling through the constructor", () => {
  it("composes both units and serves the consumer's contract over the sibling's handler", async () => {
    const runtime = createPluginRuntime({
      registry: {
        greeter: { module: GreeterPlugin },
        consumer: { module: ConsumerPlugin },
      },
    });

    const greeter = await runtime.usePlugin("greeter", { variables: {}, secrets: {} });
    const consumer = await runtime.usePlugin(
      "consumer",
      { variables: {}, secrets: {} },
      {
        greeter: {
          client: greeter.createClient as never,
          router: greeter.router as never,
        },
      },
    );

    const client = consumer.createClient(undefined as never);
    const result = await client.hello({ name: "spike" });
    expect(result).toEqual({ message: "hello spike" });
  });

  it("a missing sibling fails the boot loud — degraded, not a request-time optional", async () => {
    const runtime = createPluginRuntime({
      registry: { consumer: { module: ConsumerPlugin } },
    });

    await expect(runtime.usePlugin("consumer", { variables: {}, secrets: {} })).rejects.toThrow(
      /requires greeter/,
    );
  });
});
