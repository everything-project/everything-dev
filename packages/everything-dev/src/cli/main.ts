#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeStdio from "@effect/platform-node/NodeStdio";
import * as NodeTerminal from "@effect/platform-node/NodeTerminal";
import { type Cause, Effect, Exit, Layer, Terminal } from "effect";
import { CliError, CliOutput, Command } from "effect/cli";
import { effectLogLayer } from "../services/dev/effect-log";
import { formatUnknownError } from "../utils/errors";
import { bosCommands } from "./commands";
import { CliBoot } from "./runtime";

const packageVersion = (): string => {
  try {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 4; depth += 1) {
      const manifest = join(dir, "package.json");
      if (existsSync(manifest)) {
        return (
          (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version ?? "0.0.0"
        );
      }
      dir = dirname(dir);
    }
  } catch {
    return "0.0.0";
  }
  return "0.0.0";
};

const root = Command.make("bos", {}, () => Effect.void).pipe(
  Command.withDescription(
    "everything.dev — five commands run the loop: init → plugin add → dev → check → deploy. 'everything-dev' and 'bos' are the same CLI.",
  ),
  Command.withSubcommands(bosCommands()),
);

export const cliRoot = root;

/**
 * Keeps requested help and version output; suppresses the implicit help the
 * default presenter prints on parse failures (runCli renders those itself).
 */
const quietImplicitHelp = Layer.succeed(CliOutput.Presenter, {
  present: (event) =>
    event._tag === "Help" && event.reason === "Implicit"
      ? Effect.void
      : CliOutput.defaultPresenter.present(event),
});

const CliLive = Layer.mergeAll(
  CliBoot.layer,
  NodeStdio.layer,
  NodeTerminal.layer,
  NodeChildProcessSpawner.layer,
  NodeFileSystem.layer,
  NodePath.layer,
  effectLogLayer(),
).pipe(Layer.provideMerge(quietImplicitHelp));

/** One `[CLI]` line per parse error, then a `--help` pointer. A retired
 * `--deploy` flag gets the migration pointer instead of the generic
 * unrecognized-option line (#1735). */
export const renderCliParseErrors = (errors: ReadonlyArray<unknown>): string[] => {
  const lines: string[] = [];
  for (const error of errors) {
    if (!(error instanceof Object)) continue;
    const tag = (error as { _tag?: string })._tag;
    const option = (error as { option?: string }).option;
    if (tag === "UnrecognizedOption" && option === "--deploy") {
      lines.push(
        "[CLI] `--deploy` is retired — `bos publish` is config-only; `bos deploy` runs the full train.",
      );
      lines.push(
        "[CLI] The execution tier derives from the authored config: `ci.railway.service` (or an owned runtime image) means the host legs run; without one the train publishes for the platform's shared host.",
      );
      continue;
    }
    const detail =
      CliError.getUserMessage(error) ?? (error as { message?: string | undefined }).message;
    if (detail) lines.push(`[CLI] ${detail}`);
  }
  if (lines.length > 0) lines.push("[CLI] Run with --help for usage.");
  return lines;
};

const isQuitError = (error: unknown): boolean => Terminal.isQuitError(error as object);

const isShowHelp = (error: unknown): boolean => (error as { _tag?: string })?._tag === "ShowHelp";

export const runCli = async (): Promise<void> => {
  const exit = await Effect.runPromiseExit(
    Command.run(root, { version: packageVersion(), renderErrors: false }).pipe(
      Effect.provide(CliLive),
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(NodePath.layer),
    ),
  );

  if (Exit.isSuccess(exit)) return;

  const reasons: ReadonlyArray<Cause.Reason<unknown>> =
    (exit.cause as Cause.Cause<unknown>).reasons ?? [];
  const errors = reasons
    .filter((reason) => reason?._tag === "Fail" || reason?._tag === "Die")
    .map(
      (reason) => (reason as { error?: unknown }).error ?? (reason as { defect?: unknown }).defect,
    );

  if (errors.some((error) => isQuitError(error))) process.exit(0);

  for (const error of errors) {
    if (isShowHelp(error)) {
      const help = error as { errors?: ReadonlyArray<unknown> };
      for (const line of renderCliParseErrors(help.errors ?? [])) {
        console.error(line);
      }
      continue;
    }
    console.error(
      `[CLI] ${
        (error as object) instanceof Object
          ? (CliError.getUserMessage(error as object) ?? formatUnknownError(error))
          : formatUnknownError(error)
      }`,
    );
  }
  process.exit(1);
};
