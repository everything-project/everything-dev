import { Context, Effect, Layer } from "effect";
import "@orpc/openapi/extensions/route";
import { implement } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import { oc } from "@orpc/contract";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { run } from "../../src/program";
import { Plugin } from "../../src/unit";

const contract = oc.router({
  ping: oc
    .route({ method: "GET", path: "/ping" })
    .output(z.object({ ok: z.literal(true), unit: z.string() })),
});

const variablesSchema = z.object({ name: z.string() });
const secretsSchema = z.object({});

class Greeter extends Context.Service<Greeter, { greet(): Effect.Effect<string> }>()(
  "test/program/Greeter",
) {}

const GreeterLive = (name: string): Layer.Layer<Greeter> =>
  Layer.succeed(Greeter, { greet: () => Effect.succeed(name) });

const builder = implement(contract).$context<WithEffectContext<any>>();

const unit = Plugin(
  "programmed",
  { variables: variablesSchema, secrets: secretsSchema, contract },
  (config) =>
    Effect.gen(function* () {
      const greeter = Context.get(yield* Layer.build(GreeterLive(config.variables.name)), Greeter);
      return {
        rpc: {
          ping: builder.ping.effect(function* () {
            return { ok: true as const, unit: yield* greeter.greet() };
          }),
        },
      };
    }),
);

describe("run — the program carrier's boot", () => {
  it("boots a unit's contract over http with health and rpc", async () => {
    const instance = new (unit as unknown as { new (): Parameters<typeof run>[0] })();
    const server = await run(
      instance,
      {
        pluginId: "programmed",
        variables: { name: "programmed" },
        secrets: {},
      },
      { port: 0 },
    );

    const health = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(health.status).toBe(200);

    const response = await fetch(`http://127.0.0.1:${server.port}/rpc/ping`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const body = (await response.json()) as { json?: { ok: boolean; unit: string } };
    expect(response.status).toBe(200);
    expect(body.json).toEqual({ ok: true, unit: "programmed" });

    await server.close();
  }, 20_000);
});
