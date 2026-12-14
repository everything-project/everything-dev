import { Effect, Layer } from "effect";
import { buildUnitRuntime, contractServiceLayer, serveUnit, wireCarrier } from "../../bridge";
import { router } from "./handlers";
import { Vault, Live } from "./service";

/**
 * The orchestrator unit as a PROGRAM. Its vault sibling is reached over the
 * wire (VAULT_URL from the supervisor) — the same tag, the same handlers: the
 * only line that names a transport is the Layer.provide below.
 */
const port = Number(process.env.UNIT_PORT ?? 4621);
const vaultUrl = process.env.VAULT_URL ?? "http://127.0.0.1:4611";

const sinks = {
  usage: {
    record: (event: Record<string, unknown>) => {
      console.log(`@usage ${JSON.stringify(event)}`);
    },
  },
  log: (line: string) => console.log(`[orchestrator] ${line}`),
};

const program = Effect.gen(function* () {
  const layer = Live.pipe(Layer.provide(contractServiceLayer(Vault, wireCarrier(vaultUrl))));
  const unit = yield* buildUnitRuntime(layer);
  const server = yield* Effect.promise(() => serveUnit({ router, unit, port, sinks }));

  const shutdown = Effect.gen(function* () {
    yield* Effect.promise(() => server.close());
    yield* Effect.promise(() => unit.close());
    yield* Effect.sync(() => process.exit(0));
  });
  process.on("SIGTERM", () => void Effect.runPromise(shutdown));
  process.on("SIGINT", () => void Effect.runPromise(shutdown));

  yield* Effect.never;
});

Effect.runPromise(program).catch((error) => {
  console.error(`[orchestrator] boot failed: ${String(error)}`);
  process.exit(1);
});
