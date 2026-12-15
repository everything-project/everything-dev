import type { FileSystem, Path, Terminal } from "effect";

export interface PromptEnvironment {
  terminal: Terminal.Terminal;
  fileSystem: FileSystem.FileSystem;
  path: Path.Path;
}

export interface CommandContext {
  client: any;
  input: any;
  descriptor: { key: string };
  projectDir?: string;
  configPath?: string | null;
  outdatedWarning: unknown;
  promptEnvironment?: PromptEnvironment;
}

export type CommandRunner = (ctx: CommandContext) => Promise<void>;
export type ResultRenderer = (result: any, ctx: CommandContext) => Promise<void> | void;
