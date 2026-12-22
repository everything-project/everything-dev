import * as NodePath from "@effect/platform-node/NodePath";
import { Cause, Effect, Exit, Layer } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type { BundleCacheError } from "every-plugin/remote-runtime";
import { describe, expect, it } from "vitest";
import {
  bundleCacheRoot,
  readBundleCache,
  writeBundleCache,
} from "../../src/services/registry/bundle-cache";

const BUNDLE_URL = "https://gw.example/bundles/acct/gw/entry.js";

const notFound = (method: string): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "fs",
    method,
    description: "ENOENT",
  });

/** An in-memory FileSystem over a byte map. Unbacked reads fail NotFound,
 * matching a real miss. */
const memoryFsLayer = (files: Map<string, Uint8Array>): Layer.Layer<FileSystem.FileSystem> =>
  FileSystem.layerNoop({
    exists: (path) => Effect.succeed(files.has(path)),
    readFile: (path) => {
      const data = files.get(path);
      return data === undefined ? Effect.fail(notFound("readFile")) : Effect.succeed(data);
    },
    makeDirectory: () => Effect.void,
    writeFile: (path, data) => Effect.sync(() => void files.set(path, data)),
    rename: (from, to) =>
      Effect.suspend(() => {
        const data = files.get(from);
        if (data === undefined) return Effect.fail(notFound("rename"));
        files.delete(from);
        files.set(to, data);
        return Effect.void;
      }),
  });

const ioLayer = (files: Map<string, Uint8Array>): Layer.Layer<FileSystem.FileSystem | Path.Path> =>
  Layer.mergeAll(memoryFsLayer(files), NodePath.layer);

describe("readBundleCache / writeBundleCache — the R-channel I/O", () => {
  it("write → read round-trips the bytes under the CDN-style key", async () => {
    const files = new Map<string, Uint8Array>();
    const bytes = new TextEncoder().encode("entry-bytes");

    await Effect.runPromise(Effect.provide(writeBundleCache(BUNDLE_URL, bytes), ioLayer(files)));
    const key = `${bundleCacheRoot()}/acct/gw/entry.js`;
    expect(files.has(key)).toBe(true);
    expect(files.has(`${key}.tmp`)).toBe(false);

    const read = await Effect.runPromise(
      Effect.provide(readBundleCache(BUNDLE_URL), ioLayer(files)),
    );
    expect(read).not.toBeNull();
    expect(new TextDecoder().decode(read as Uint8Array)).toBe("entry-bytes");
  });

  it("a read over an empty cache is a miss (null), not an error", async () => {
    expect(
      await Effect.runPromise(Effect.provide(readBundleCache(BUNDLE_URL), ioLayer(new Map()))),
    ).toBeNull();
  });

  it("urls the seam refuses are null on read and write (no fs traffic)", async () => {
    const files = new Map<string, Uint8Array>();
    for (const url of [
      "ftp://gw.example/bundles/a/g/f.js",
      "https://gw.example/not-bundles/a/g/f.js",
      "https://gw.example/bundles/a/g/",
      "not a url",
    ]) {
      expect(
        await Effect.runPromise(Effect.provide(readBundleCache(url), ioLayer(files))),
      ).toBeNull();
      await Effect.runPromise(
        Effect.provide(writeBundleCache(url, new Uint8Array([1])), ioLayer(files)),
      );
    }
    expect(files.size).toBe(0);
  });

  it("the traversal guard: a decoded rest escaping the root never resolves", async () => {
    const files = new Map<string, Uint8Array>();
    const escapeUrl = "https://gw.example/bundles/acct/gw/..%2F..%2Fescape.js";

    expect(
      await Effect.runPromise(Effect.provide(readBundleCache(escapeUrl), ioLayer(files))),
    ).toBeNull();
    await Effect.runPromise(
      Effect.provide(writeBundleCache(escapeUrl, new Uint8Array([1])), ioLayer(files)),
    );
    const root = bundleCacheRoot();
    const outside = [...files.keys()].filter((key) => !key.startsWith(`${root}/`));
    expect(outside).toEqual([]);
  });

  it("a write failure reports BundleCacheError with the write op", async () => {
    const failingLayer = FileSystem.layerNoop({
      makeDirectory: () => Effect.fail(notFound("mkdir")),
    });
    const exit = await Effect.runPromiseExit(
      Effect.provide(
        writeBundleCache(BUNDLE_URL, new TextEncoder().encode("bytes")),
        Layer.mergeAll(failingLayer, NodePath.layer),
      ),
    );
    if (Exit.isSuccess(exit)) throw new Error("expected the write to fail");
    const errorOption = Cause.findErrorOption(exit.cause);
    if (Option.isNone(errorOption)) throw new Error("expected a typed failure");
    const error = errorOption.value as BundleCacheError;
    expect(error._tag).toBe("BundleCacheError");
    expect(error.op).toBe("write");
    expect(error.url).toBe(BUNDLE_URL);
  });
});
