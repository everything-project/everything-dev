import process from "node:process";
import { Effect, FileSystem, Option, Path, Terminal } from "effect";
import { Command } from "effect/cli";
import { formatUnknownError } from "../utils/errors";
import type { CommandContext } from "./commands/context";
import { compileCommandParams } from "./flags";
import { bootCliRuntime, printCliBanner, warnIfOutdated } from "./runtime";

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
  for (const [field, value] of Object.entries(input)) {
    if (!field.endsWith("Flag")) continue;
    const name = field.slice(0, -"Flag".length);
    if (!(name in input)) input[name] = value;
    delete input[field];
  }
  return input;
};

export const bosCommand = (
  path: readonly string[],
  wiring: BosCommandWiring,
  summary: string,
  short: string,
) => {
  const { params } = compileCommandParams(wiring.key);
  const name = path[path.length - 1]!;

  const handler = (config: Record<string, unknown>) =>
    Effect.gen(function* () {
      const promptEnvironment = {
        terminal: yield* Terminal.Terminal,
        fileSystem: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
      };

      yield* Effect.tryPromise({
        try: async (): Promise<void> => {
          const input = unwrapCliInput(config);
          printCliBanner(input.json === true);

          const runtime = await bootCliRuntime(
            typeof input.configPath === "string" ? input.configPath : undefined,
          );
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

          if ((wiring.exitOnResultError ?? true) && result?.status === "error") {
            console.error(`[CLI] ${formatUnknownError(result.error)}`);
            process.exit(1);
          }

          await wiring.render?.(result, ctx);
        },
        catch: (error) => {
          console.error(`[CLI] ${formatUnknownError(error)}`);
          process.exit(1);
        },
      });
    });

  const command = Command.make(name, params, handler);
  return command.pipe(Command.withDescription(summary), Command.withShortDescription(short));
};
