import { type ChildProcess, spawn } from "node:child_process";
import type { Writable } from "node:stream";
import { SUPERVISOR_PIPE_HANDSHAKE, supervisorPipeEnv } from "every-plugin/dev/watch";

export interface SupervisedSpawnInput {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string | undefined;
  readonly stdio: readonly [
    "inherit" | "ignore" | "pipe",
    "inherit" | "ignore" | "pipe",
    "inherit" | "ignore" | "pipe",
  ];
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly detached?: boolean | undefined;
}

export const spawnSupervised = (input: SupervisedSpawnInput): ChildProcess => {
  const [stdin, stdout, stderr] = input.stdio;
  const child = spawn(input.command, [...input.args], {
    cwd: input.cwd,
    env: { ...input.env, ...supervisorPipeEnv() },
    stdio: [stdin, stdout, stderr, "pipe"],
    detached: input.detached ?? false,
  });

  const deathPipe = child.stdio[3] as Writable | null;
  deathPipe?.on("error", () => {});
  deathPipe?.write(SUPERVISOR_PIPE_HANDSHAKE);
  child.once("exit", () => {
    deathPipe?.destroy();
  });
  return child;
};
