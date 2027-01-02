import process from "node:process";
import { Effect, FileSystem, Option, Path, Terminal } from "effect";
import { Command } from "effect/cli";
import { formatUnknownError } from "../utils/errors";
import type { CommandContext } from "./commands/context";
import { compileCommandParams, foldPositionalFlags } from "./flags";
import { CliBoot, printCliBanner, warnIfOutdated } from "./runtime";

export interface BosCommandWiring {
  key: string;
  preCall?: (ctx: CommandContext) => Promise<void>;
  runner?: (ctx: CommandContext) => Promise<void>;
  render?: (result: any, ctx: CommandContext) => Promise<void> | void;
  exitOnResultError?: boolean;
}

export const unwrapCliInput = (config: Record<string, unknown>): Record<string, unknown> => {
  const input: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(config)) {
    const resolved = Option.isOption(value) ? Option.getOrUndefined(value) : value;
    if (resolved === undefined) continue;
    if (Array.isArray(resolved) && resolved.length === 0) continue;
    input[field] = resolved;
  }
  return foldPositionalFlags(input);
};

export const bosCommand = (
  path: readonly string[],
  wiring: BosCommandWiring,
  summary: string,
  short: string,
  options?: { description?: string; examples?: readonly string[] },
) => {
  const { params } = compileCommandParams(wiring.key);
  const name = path[path.length - 1]!;

  const handler = Effect.fn("cli.command")(function* (config: Record<string, unknown>) {
    const cliBoot = yield* CliBoot;
    const promptEnvironment = {
      terminal: yield* Terminal.Terminal,
      fileSystem: yield* FileSystem.FileSystem,
      path: yield* Path.Path,
    };

    const input = unwrapCliInput(config);
    printCliBanner(input.json === true);
    const configPathOverride = typeof input.configPath === "string" ? input.configPath : undefined;

    yield* Effect.tryPromise({
      try: async (): Promise<void> => {
        const runtime = await Effect.runPromise(cliBoot.boot(configPathOverride));
        const outdatedWarning = await warnIfOutdated(runtime.client, wiring.key);

        const ctx: CommandContext = {
          client: runtime.client,
          input,
          descriptor: { key: wiring.key },
          projectDir: runtime.projectDir,
          configPath: runtime.configPath,
          outdatedWarning,
          promptEnvironment,
        };

        await wiring.preCall?.(ctx);

        if (wiring.runner) {
          await wiring.runner(ctx);
          return;
        }

        const result = await runtime.client[wiring.key](input);

        const renderNotices = () => {
          for (const notice of result?.notices ?? []) console.log(notice);
        };

        if ((wiring.exitOnResultError ?? true) && result?.status === "error") {
          console.error(`[CLI] ${formatUnknownError(result.error)}`);
          renderNotices();
          process.exit(1);
        }

        await wiring.render?.(result, ctx);
        renderNotices();
      },
      catch: (error) => {
        console.error(`[CLI] ${formatUnknownError(error)}`);
        process.exit(1);
      },
    });
  });

  const command = Command.make(name, params, handler).pipe(
    Command.withDescription(options?.description ?? summary),
    Command.withShortDescription(short),
  );
  const structuredExamples = (options?.examples ?? []).map((line) => {
    const [command, description] = line.split(/\s+#\s+/, 2);
    return { command: command ?? line, description };
  });
  return structuredExamples.length > 0
    ? command.pipe(Command.withExamples(structuredExamples))
    : command;
};
