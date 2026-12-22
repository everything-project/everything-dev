import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { Layer } from "effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

/** The node implementation of the platform `FileSystem`/`Path` services.
 * Promise-world callers close their R-carrying effects with it
 * (`Effect.provide(effect, NodeIoLayer)`); Effect consumers provide the
 * platform layers themselves. */
export const NodeIoLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
);
