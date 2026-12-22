import { Effect, Layer } from "effect";
import { buildUnitRuntime, serveUnit } from "../../bridge";
import { router } from "./handlers";
import { Live } from "./service";

/**
 * The vault unit as a PROGRAM — the same router the in-process carrier serves,
 * booted in its own process. `node --import tsx program.ts --port 4611`.
 * The supervisor spawns this, health-probes it, restarts it on crash.
 */
const port = Number(process.env.UNIT_PORT ?? 4611);

const sinks = {
  usage: {
    record: (event: Record<string, unknown>) => {
      // usage crosses the process boundary as structured stdout — the
      // supervisor parses these out of the pipe into the same store it uses
      // for in-process units
      console.log(`@usage ${JSON.stringify(event)}`);
    },
  },
  log: (line: string) => console.log(`[vault] ${line}`),
};

const program = Effect.gen(function* () {
  const unit = yield* buildUnitRuntime(Live);
  const server = yield* Effect.promise(() =>
    serveUnit({ router, unit, port, sinks }),
  );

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
  console.error(`[vault] boot failed: ${String(error)}`);
  process.exit(1);
});
