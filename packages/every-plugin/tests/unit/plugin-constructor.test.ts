import { Context, Effect, Exit, Layer, Scope } from "effect";
import "@orpc/openapi/extensions/route";
import { implement } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import { oc } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PluginIdTag } from "../../src/plugin";
import { Plugin, type UnitExports } from "../../src/unit";

const contract = oc.router({
  ping: oc
    .route({ method: "GET", path: "/ping" })
    .output(z.object({ ok: z.literal(true), from: z.string() })),
});

const variablesSchema = z.object({ name: z.string() });
const secretsSchema = z.object({ TOKEN: z.string() });

class Greeter extends Context.Service<Greeter, { greet(): Effect.Effect<string> }>()(
  "test/unit/Greeter",
) {}

const GreeterLive = (name: string): Layer.Layer<Greeter> =>
  Layer.succeed(Greeter, { greet: () => Effect.succeed(`hello ${name}`) });

const builder =
  implement(contract).$context<import("@orpc/experimental-effect").WithEffectContext<any>>();

const router = {
  ping: builder.ping.effect(function* () {
    const greeter = yield* Greeter;
    return { ok: true as const, from: yield* greeter.greet() };
  }),
};

type Program = (config: {
  pluginId: string;
  variables: { name: string };
  secrets: { TOKEN: string };
}) => Effect.Effect<UnitExports, unknown>;

interface PluginInstance {
  initialize: (
    config: Parameters<Program>[0],
  ) => Effect.Effect<Layer.Layer<any, Error, any>, unknown, any>;
  createRouter: (plugins: Record<string, unknown>) => Record<string, unknown>;
}

const makeInstance = (program: Program): PluginInstance => {
  const ctor = Plugin(
    "test-unit",
    { variables: variablesSchema, secrets: secretsSchema, contract },
    program,
  ) as unknown as { new (): PluginInstance };
  return new ctor();
};

const initialize = async (instance: PluginInstance) => {
  const input = {
    pluginId: "test-unit",
    variables: { name: "bank" },
    secrets: { TOKEN: "t" },
  };
  const bootScope = await Effect.runPromise(Scope.make());
  return await Effect.runPromise(
    instance
      .initialize(input)
      .pipe(
        Effect.provideService(PluginIdTag, "test-unit"),
        Effect.provideService(Scope.Scope, bootScope),
      ) as Effect.Effect<Layer.Layer<any, Error, never>, unknown>,
  ).finally(() => void Effect.runPromise(Scope.close(bootScope, Exit.void)));
};

describe("Plugin — the Effectful Constructor authoring surface", () => {
  it("receives the resolved config and returns the exported layer", async () => {
    const instance = makeInstance((config) =>
      Effect.succeed({
        rpc: router,
        layer: GreeterLive(config.variables.name),
      }),
    );

    const layer = await initialize(instance);
    const scope = await Effect.runPromise(Scope.make());
    const context = await Effect.runPromise(
      Layer.buildWithScope(layer, scope).pipe(Effect.provideService(Scope.Scope, scope)),
    );
    const greeter = Context.get(context as Context.Context<any>, Greeter);
    expect(await Effect.runPromise(greeter.greet())).toBe("hello bank");
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });

  it("createRouter returns the unit's implemented procedures after initialize", async () => {
    const instance = makeInstance(() => Effect.succeed({ rpc: router } satisfies UnitExports));

    await initialize(instance);
    const exported = instance.createRouter({}) as Record<string, unknown>;
    expect(Object.keys(exported)).toContain("ping");
  });

  it("units without services boot with an empty layer", async () => {
    const instance = makeInstance(() => Effect.succeed({ rpc: router } satisfies UnitExports));
    const layer = await initialize(instance);
    expect(layer).toBeDefined();
  });

  it("a failing program fails initialize (boot-time degradation, never request-time)", async () => {
    const instance = makeInstance(() => Effect.fail(new Error("bad config")));
    await expect(initialize(instance)).rejects.toThrow(/bad config/);
  });
});
