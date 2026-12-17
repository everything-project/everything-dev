import { Effect, FileSystem, Layer, Path, Stdio, Terminal } from "effect";
import { Command } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";
import { unwrapCliInput } from "../../src/cli/command";
import { compileCommandParams } from "../../src/cli/flags";
import { cliCommandMeta } from "../../src/contract.meta";

const TestLayers = (displayed: string[]) =>
  Layer.mergeAll(
    Stdio.layerTest({ args: Effect.succeed([]) }),
    Layer.succeed(
      Terminal.Terminal,
      Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die("unused"),
        readInput: Effect.die("unused"),
        readLine: Effect.die("unused"),
        display: (text: string) => Effect.sync(() => displayed.push(text)),
      }),
    ),
    FileSystem.layerNoop({}),
    Path.layer,
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make(() => Effect.die("unused")),
    ),
  );

export interface CliProbeResult {
  outcome: "success" | "failure";
  captured: Record<string, unknown> | undefined;
  output: string;
  /** The failure's error value when the outcome is a failure. */
  error?: unknown;
}

const runProbe = async (root: unknown, args: ReadonlyArray<string>): Promise<CliProbeResult> => {
  const displayed: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  const originalLog = console.log;
  process.stdout.write = ((chunk: unknown) => {
    displayed.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  console.log = (...parts: unknown[]) => {
    displayed.push(parts.map(String).join(" "));
  };
  try {
    const exit = await Effect.runPromiseExit(
      // oxlint-disable-next-line effecttsgo/missing-effect-context -- probe passes `root as never`, so Command.runWith's context resolves as unknown
      Command.runWith(root as never, { version: "test", renderErrors: false })([...args]).pipe(
        Effect.provide(TestLayers(displayed)),
      ),
    );
    if (exit._tag === "Success") {
      return { outcome: "success" as const, captured: undefined, output: displayed.join("") };
    }
    const cause = exit.cause as {
      reasons?: ReadonlyArray<{ _tag?: string; error?: unknown; defect?: unknown }>;
    };
    const reason = (cause.reasons ?? []).find(
      (entry) => entry?._tag === "Fail" || entry?._tag === "Die",
    );
    const error = reason?.error !== undefined ? reason.error : reason?.defect;
    return {
      outcome: "failure" as const,
      captured: undefined,
      output: displayed.join(""),
      error,
    };
  } finally {
    process.stdout.write = originalWrite;
    console.log = originalLog;
  }
};

const probeRootFor = (key: string, onConfig: (config: Record<string, unknown>) => void) => {
  const { params } = compileCommandParams(key);
  const meta = (cliCommandMeta as Record<string, { commandPath?: string[] }>)[key];
  const path = meta?.commandPath ?? [key];
  const probe = Command.make(path[path.length - 1]!, params as never, (config) =>
    Effect.sync(() => onConfig(unwrapCliInput(config as Record<string, unknown>))),
  );
  return Command.make("bos", {}, () => Effect.void).pipe(Command.withSubcommands([probe]));
};

export const probeCommandInput = async (
  key: string,
  args: ReadonlyArray<string>,
): Promise<CliProbeResult> => {
  let captured: Record<string, unknown> | undefined;
  const root = probeRootFor(key, (config) => {
    captured = config;
  });
  const result = await runProbe(root, args);
  return { ...result, captured: result.outcome === "success" ? captured : undefined };
};

export const runCliRoot = async (args: ReadonlyArray<string>): Promise<CliProbeResult> => {
  const { cliRoot } = await import("../../src/cli/main");
  return runProbe(cliRoot as never, args);
};
