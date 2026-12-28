import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { glob } from "glob";
import { NodeIoLayer } from "../../platform/node-io";
import { AuditFileError } from "./domain";

const execFileAsync = promisify(execFile);

/** The audit seams ride the platform `FileSystem`/`Path` services (#1471),
 * closed with the shared `NodeIoLayer` inside each seam — the R channel stays
 * `never` and the typed `AuditFileError` error channel is unchanged, so the
 * checks compose exactly as before. Tests seam at the function boundary. */

export const listFiles = (projectDir: string, pattern: string | string[]) =>
  Effect.tryPromise({
    try: async () =>
      glob(pattern, {
        cwd: projectDir,
        nodir: true,
        dot: false,
        absolute: false,
      }),
    catch: (error) =>
      new AuditFileError({
        op: "glob",
        target: Array.isArray(pattern) ? pattern.join(" ") : pattern,
        cause: error,
      }),
  });

export const fileExists = (projectDir: string, relativePath: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs
      .exists(path.join(projectDir, relativePath))
      .pipe(Effect.orElseSucceed(() => false));
  }).pipe(Effect.provide(NodeIoLayer));

export const readText = (
  projectDir: string,
  relativePath: string,
): Effect.Effect<string, AuditFileError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs.readFileString(path.join(projectDir, relativePath), "utf-8");
  }).pipe(
    Effect.catch((error) =>
      Effect.fail(new AuditFileError({ op: "read", target: relativePath, cause: error })),
    ),
    Effect.provide(NodeIoLayer),
  );

export const writeText = (
  projectDir: string,
  relativePath: string,
  content: string,
): Effect.Effect<string, AuditFileError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = path.join(projectDir, relativePath);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, content);
    return relativePath;
  }).pipe(
    Effect.catch((error) =>
      Effect.fail(new AuditFileError({ op: "write", target: relativePath, cause: error })),
    ),
    Effect.provide(NodeIoLayer),
  );

export const removePath = (
  projectDir: string,
  relativePath: string,
): Effect.Effect<string, AuditFileError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.remove(path.join(projectDir, relativePath), { force: true, recursive: true });
    return relativePath;
  }).pipe(
    Effect.catch((error) =>
      Effect.fail(new AuditFileError({ op: "remove", target: relativePath, cause: error })),
    ),
    Effect.provide(NodeIoLayer),
  );

export const runCommand = (cwd: string, command: string, args: readonly string[]) =>
  Effect.tryPromise({
    try: async () => {
      const { stdout } = await execFileAsync(command, [...args], {
        cwd,
        maxBuffer: 16 * 1024 * 1024,
      });
      return stdout;
    },
    catch: (error) =>
      new AuditFileError({
        op: "command",
        target: `${command} ${args.join(" ")}`,
        cause: error,
      }),
  });
