import * as NodePath from "@effect/platform-node/NodePath";
import { Effect, Layer } from "effect";
import * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import { describe, expect, it } from "vitest";
import { detectLocalPackages } from "../../src/services/workspace/linked-packages";
import type { RuntimeConfig } from "../../src/types";

/** An in-memory FileSystem over an existing-path set — no fixture dirs. */
const memoryFsLayer = (present: Set<string>): Layer.Layer<FileSystem.FileSystem> =>
  FileSystem.layerNoop({
    exists: (path) => Effect.succeed(present.has(path)),
  });

const run = <A>(
  effect: Effect.Effect<A, never, FileSystem.FileSystem | Path.Path>,
  present: Set<string>,
): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, Layer.mergeAll(memoryFsLayer(present), NodePath.layer)));

const runtimeWith = (localPaths: Record<string, string | undefined>): RuntimeConfig =>
  ({
    ui: { localPath: localPaths.ui },
    api: { localPath: localPaths.api },
    host: { localPath: localPaths.host },
    auth: { localPath: localPaths.auth },
    plugins: {
      votes: { localPath: localPaths.votes, ui: { localPath: localPaths.votesUi } },
    },
  }) as unknown as RuntimeConfig;

describe("detectLocalPackages — the local surface over the injected FileSystem", () => {
  it("registers every surface whose package.json exists, named by slot", async () => {
    const present = new Set([
      "/w/ui/package.json",
      "/w/api/package.json",
      "/w/host/package.json",
      "/w/auth/package.json",
      "/w/plugins/votes/package.json",
      "/w/plugins/votes-ui/package.json",
    ]);
    const packages = await run(
      detectLocalPackages(
        undefined,
        runtimeWith({
          ui: "/w/ui",
          api: "/w/api",
          host: "/w/host",
          auth: "/w/auth",
          votes: "/w/plugins/votes",
          votesUi: "/w/plugins/votes-ui",
        }),
        "/w",
      ),
      present,
    );
    expect(packages.map((pkg) => pkg.name)).toEqual([
      "ui",
      "api",
      "host",
      "plugin:votes",
      "plugin-ui:votes",
      "auth",
    ]);
  });

  it("a missing package.json drops the surface; the host falls back to <configDir>/host", async () => {
    const present = new Set(["/w/host/package.json"]);
    const packages = await run(
      detectLocalPackages(
        undefined,
        runtimeWith({
          ui: "/missing/ui",
          api: "/missing/api",
          host: undefined,
          auth: "/missing/auth",
        }),
        "/w",
      ),
      present,
    );
    expect(packages).toEqual([{ name: "host", dir: "/w/host" }]);
  });
});
