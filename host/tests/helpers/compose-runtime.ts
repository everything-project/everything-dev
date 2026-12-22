import { Effect, Layer } from "effect";
import { IntegritySpine } from "every-plugin/remote-runtime";
import { CompositionRuntime, CompositionRuntimeLive } from "../../src/services/federation/instance";
import { makeSsrSpine } from "../../src/services/federation/shared";

export const UI_NAMES = [
  "react",
  "react-dom",
  "@orpc/client",
  "@orpc/contract",
  "@tanstack/react-query",
  "@tanstack/react-router",
  "@lingui/core",
  "@lingui/react",
];

export const buildCompositionRuntime = async (
  spine: IntegritySpine["Service"] = makeSsrSpine(),
): Promise<(typeof CompositionRuntime)["Service"]> =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* CompositionRuntime;
    }).pipe(
      Effect.provide(CompositionRuntimeLive),
      Effect.provide(Layer.succeed(IntegritySpine, spine)),
    ),
  ) as never as (typeof CompositionRuntime)["Service"];
