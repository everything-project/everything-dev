import * as NodePath from "@effect/platform-node/NodePath";
import { Effect, Exit, Layer } from "effect";
import * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { describe, expect, it } from "vitest";
import { ManifestSchema } from "../../src/services/platform/manifest-schema";
import {
  type ManifestCacheRecord,
  manifestCacheFreshness,
  readManifestCache,
  writeManifestCache,
} from "../../src/services/registry/cache";

const notFound = (method: string): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "fs",
    method,
    description: "ENOENT",
  });

/** An in-memory FileSystem over a string map — the injected Layer the
 * cache's R-channel I/O runs against. Unbacked reads fail NotFound. */
const memoryFsLayer = (files: Map<string, string>): Layer.Layer<FileSystem.FileSystem> =>
  FileSystem.layerNoop({
    exists: (path) => Effect.succeed(files.has(path)),
    readFileString: (path) => {
      const data = files.get(path);
      return data === undefined ? Effect.fail(notFound("readFile")) : Effect.succeed(data);
    },
    writeFileString: (path, data) => Effect.sync(() => void files.set(path, data)),
    makeDirectory: () => Effect.void,
  });

const ioLayer = (files: Map<string, string>): Layer.Layer<FileSystem.FileSystem | Path.Path> =>
  Layer.mergeAll(memoryFsLayer(files), NodePath.layer);

const record = (frameworkVersion: string, resolvedAt: number): ManifestCacheRecord => ({
  schemaVersion: 1,
  kind: "everything-dev/platform-manifest-cache",
  resolvedAt: new Date(resolvedAt).toISOString(),
  source: { account: "dev.everything.near", gateway: "everything.dev" },
  manifest: ManifestSchema.parse({
    schemaVersion: 1,
    kind: "everything-dev/platform-manifest",
    frameworkVersion,
    everyPluginVersion: "1.0.0",
    image: { ref: "ghcr.io/everything-project/everything-dev", tags: [`v${frameworkVersion}`] },
    catalog: { effect: "4.0.0" },
    sharedDeps: {},
    templateInventory: [],
    compat: { minChild: "1.0.0" },
  }),
  provenance: "record",
});

const NOW = 1_800_000_000_000;

describe("readManifestCache / writeManifestCache — I/O over the injected FileSystem", () => {
  it("write → read round-trips the record at <configDir>/.bos/manifest.json", async () => {
    const files = new Map<string, string>();
    const written = record("2.0.0", NOW);

    await Effect.runPromise(
      Effect.provide(writeManifestCache({ configDir: "/cfg", record: written }), ioLayer(files)),
    );
    expect(files.get("/cfg/.bos/manifest.json")).toBe(`${JSON.stringify(written, null, 2)}\n`);

    const read = await Effect.runPromise(
      Effect.provide(readManifestCache({ configDir: "/cfg", now: () => NOW }), ioLayer(files)),
    );
    expect(read).toEqual({ state: "hit", record: written });
  });

  it("every read trouble is a miss, never a failure — absent, unreadable, corrupt, foreign-kind", async () => {
    const expectMiss = (files: Map<string, string>) =>
      expect(
        Effect.runSync(Effect.provide(readManifestCache({ configDir: "/cfg" }), ioLayer(files))),
      ).toEqual({ state: "miss" });

    expectMiss(new Map());
    expectMiss(new Map<string, string>([["/cfg/.bos/manifest.json", "{ not json"]]));
    expectMiss(
      new Map<string, string>([
        ["/cfg/.bos/manifest.json", JSON.stringify({ kind: "something-else" })],
      ]),
    );

    const failingLayer = FileSystem.layerNoop({
      exists: () => Effect.succeed(true),
      readFileString: () => Effect.fail(notFound("readFile")),
    });
    expect(
      Effect.runSync(
        Effect.provide(
          readManifestCache({ configDir: "/cfg" }),
          Layer.mergeAll(failingLayer, NodePath.layer),
        ),
      ),
    ).toEqual({ state: "miss" });
  });

  it("write failures never fail the resolution (the best-effort policy)", async () => {
    const failingLayer = FileSystem.layerNoop({
      makeDirectory: () => Effect.fail(notFound("mkdir")),
    });
    const exit = await Effect.runPromiseExit(
      Effect.provide(
        writeManifestCache({ configDir: "/cfg", record: record("2.0.0", NOW) }),
        Layer.mergeAll(failingLayer, NodePath.layer),
      ),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("a pin in force only hits the matching release", async () => {
    const files = new Map<string, string>();
    await Effect.runPromise(
      Effect.provide(
        writeManifestCache({ configDir: "/cfg", record: record("2.0.0", NOW) }),
        ioLayer(files),
      ),
    );
    expect(
      await Effect.runPromise(
        Effect.provide(
          readManifestCache({ configDir: "/cfg", now: () => NOW, pin: "1.0.0" }),
          ioLayer(files),
        ),
      ),
    ).toMatchObject({ state: "stale" });
  });
});

describe("manifestCacheFreshness — the #546 predicate", () => {
  const fresh = record("2.0.0", NOW);

  it("a fresh, pin-matched record hits", () => {
    expect(manifestCacheFreshness(fresh, { now: () => NOW + 1000 })).toEqual({
      state: "hit",
      record: fresh,
    });
  });

  it("past the TTL the record is stale", () => {
    expect(manifestCacheFreshness(fresh, { now: () => NOW + 25 * 60 * 60_000 }).state).toBe(
      "stale",
    );
  });

  it("an unparseable resolvedAt is stale — never trusted", () => {
    expect(
      manifestCacheFreshness({ ...fresh, resolvedAt: "not a date" }, { now: () => NOW }).state,
    ).toBe("stale");
  });
});
