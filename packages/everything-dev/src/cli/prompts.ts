import { Effect, FileSystem, Path, Terminal } from "effect";
import { Prompt } from "effect/cli";
import type { PromptEnvironment } from "./commands/context";

const runPrompt = <A>(environment: PromptEnvironment, program: Prompt.Prompt<A>): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.provideService(Terminal.Terminal, environment.terminal),
      Effect.provideService(FileSystem.FileSystem, environment.fileSystem),
      Effect.provideService(Path.Path, environment.path),
    ),
  );

export const promptConfirm = (
  environment: PromptEnvironment,
  message: string,
  initial: boolean,
): Promise<boolean> => runPrompt(environment, Prompt.Confirm({ message, initial }));

export const promptSelect = <A>(
  environment: PromptEnvironment,
  options: {
    message: string;
    choices: ReadonlyArray<{ title: string; value: A; description?: string }>;
  },
): Promise<A> => runPrompt(environment, Prompt.Select<A>(options));
