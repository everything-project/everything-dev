import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { Effect, Layer } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** The platform `FileSystem`/`Path` requirement every I/O seam carries. */
export type Io = FileSystem.FileSystem | Path.Path;

/** The node implementation of the platform `FileSystem`/`Path` services.
 * Promise-world callers close their R-carrying effects with it
 * (`Effect.provide(effect, NodeIoLayer)`); Effect consumers provide the
 * platform layers themselves. Tests inject an in-memory `FileSystem`
 * through the same seam (`runIo(effect, testLayer)`). */
export const NodeIoLayer: Layer.Layer<Io> = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

/** The promise-world bridge: run an I/O effect on a layer (the node layer by
 * default), rejecting on the error channel exactly as `Effect.runPromise` does. */
export const runIo = <A>(
  effect: Effect.Effect<A, unknown, Io>,
  layer: Layer.Layer<Io> = NodeIoLayer,
): Promise<A> => Effect.runPromise(Effect.provide(effect, layer));

/** Directory-or-file existence with the path join folded in; every failure
 * (ENOENT-class and otherwise) reads as `false`, matching `existsSync`. */
export const pathExists = (
  dir: string,
  ...segments: readonly string[]
): Effect.Effect<boolean, never, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs.exists(path.join(dir, ...segments)).pipe(Effect.orElseSucceed(() => false));
  }).pipe(Effect.catch(() => Effect.succeed(false)));

/** File text or `null` when absent/unreadable — the "optional input" read. */
export const readTextIfExists = (filePath: string): Effect.Effect<string | null, never, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFileString(filePath, "utf8").pipe(Effect.orElseSucceed(() => null));
  }).pipe(Effect.catch(() => Effect.succeed(null)));

/** File bytes as a plain `Uint8Array` (the platform may hand back a Buffer). */
export const readBytes = (filePath: string): Effect.Effect<Uint8Array, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return new Uint8Array(yield* fs.readFile(filePath));
  });

/** Recursive, forced removal — the `rm -rf` shape, missing-path tolerant. */
export const removePath = (
  filePath: string,
  opts?: { readonly force?: boolean; readonly recursive?: boolean },
): Effect.Effect<void, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.remove(filePath, { force: opts?.force ?? true, recursive: opts?.recursive ?? true });
  });
