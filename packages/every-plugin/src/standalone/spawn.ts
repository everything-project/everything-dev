import { type ChildProcess, spawn } from "node:child_process";
import { Effect } from "effect";
import { WireInternal } from "./errors";

export interface SpawnedHandle {
  /** Resolves when the child announces its served URL on stdout. */
  readonly url: Promise<string>;
  /** SIGTERM → 2s → SIGKILL; resolves when the process is gone. */
  readonly kill: () => Promise<void>;
}

/**
 * The program-carrier seam — how compose boots a module's own process.
 * Production uses `nodeSpawn` (compiled `.mjs` entries from the dual-entry
 * build; `.ts` entries go through tsx for dev-authored mains). Tests provide
 * fakes; phase 2's supervisor semantics attach behind the same port.
 */
export interface SpawnPort {
  readonly spawn: (main: string, env: Readonly<Record<string, string>>) => SpawnedHandle;
}

const ANNOUNCE_TIMEOUT_MS = 20_000;
const KILL_GRACE_MS = 2000;

export const nodeSpawn: SpawnPort = {
  spawn: (main, env) => {
    const args = main.endsWith(".ts") ? ["--import", "tsx", main] : [main];
    const child: ChildProcess = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        MODULE_PORT: "0",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const url = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`module main ${main} never announced its URL`)),
        ANNOUNCE_TIMEOUT_MS,
      );
      const onData = (chunk: Buffer) => {
        const match = /^MODULE_URL=(\S+)$/m.exec(chunk.toString());
        if (match) {
          clearTimeout(timer);
          child.stdout?.off("data", onData);
          resolve(match[1]!);
        }
      };
      child.stdout?.on("data", onData);
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`module main ${main} exited before announcing (code ${code})`));
      });
    });

    return {
      url,
      kill: () =>
        new Promise<void>((done) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            done();
            return;
          }
          child.once("exit", () => done());
          child.kill("SIGTERM");
          setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS).unref();
        }),
    };
  },
};

export const announceUrl = (handle: SpawnedHandle): Effect.Effect<string, WireInternal> =>
  Effect.tryPromise({
    try: () => handle.url,
    catch: (cause) => new WireInternal({ cause }),
  });
