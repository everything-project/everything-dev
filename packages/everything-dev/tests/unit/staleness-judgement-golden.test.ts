import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Option } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkspaceMember } from "../../src/services/workspace/discovery";
import type {
  RemoteBuildCache,
  RemoteBuildCacheDistRecord,
  RemoteBuildCacheFile,
  RemoteBuildCacheHit,
  RemoteBuildCacheKey,
} from "../../src/services/workspace/remote-build-cache";
import {
  contentHashStalenessOracle,
  type StalenessVerdict,
} from "../../src/services/workspace/staleness";

const tmpDirs: string[] = [];
const tmp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DIST_BYTES = "export const built = true;\n";

const makeMemberDir = (base: string, name: string, deps: Record<string, string> = {}): string => {
  const dir = join(base, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ name, module: "dist/index.mjs", dependencies: deps })}\n`,
  );
  writeFileSync(join(dir, "src", "index.ts"), `export const ${name} = 1;\n`);
  writeFileSync(join(dir, "dist", "index.mjs"), DIST_BYTES);
  return dir;
};

const member = (dir: string, name: string, localDeps: readonly string[]): WorkspaceMember => ({
  name,
  dir,
  localDeps,
});

const judged = async (
  oracle: { judge?: (member: WorkspaceMember) => Promise<StalenessVerdict> },
  member: WorkspaceMember,
): Promise<StalenessVerdict> => {
  const verdict = await oracle.judge?.(member);
  if (!verdict) throw new Error("oracle under test must implement judge");
  return verdict;
};

const cacheOf = (
  root: string,
): {
  members: Record<
    string,
    {
      hash?: string;
      selfHash?: string;
      envKey?: string;
      deps?: Record<string, string>;
      dist?: {
        entry: string;
        hash: string;
        anchorHash: string;
        files: Record<string, [number, number]>;
      };
    }
  >;
} => JSON.parse(readFileSync(join(root, ".bos", "build-cache.json"), "utf8"));

const fileInfo = (path: string): FileSystem.File.Info => {
  const stats = statSync(path);
  return {
    type: stats.isDirectory() ? "Directory" : "File",
    size: stats.size,
    mtime: Option.some(stats.mtime),
  } as FileSystem.File.Info;
};

/**
 * A fake `FileSystem` over the node backend with an operation log — the
 * oracle's I/O must ride the injected layer (the counts prove it), not the
 * node sync APIs the discovery core keeps for itself.
 */
const fakeIoLayer = (): {
  layer: Layer.Layer<FileSystem.FileSystem | Path.Path>;
  ops: string[];
} => {
  const ops: string[] = [];
  const track = <A>(
    name: string,
    effect: Effect.Effect<A, unknown, never>,
  ): Effect.Effect<A, unknown, never> =>
    Effect.tap(effect, () => Effect.sync(() => ops.push(name)));
  const memory = FileSystem.layerNoop({
    exists: (path) => Effect.sync(() => existsSync(path)),
    stat: (path) =>
      track(
        "stat",
        Effect.try(() => fileInfo(path)),
      ),
    readFile: (path) =>
      track(
        "readFile",
        Effect.try(() => new Uint8Array(readFileSync(path))),
      ),
    writeFile: (path, data) =>
      track(
        "writeFile",
        Effect.try(() => writeFileSync(path, data)),
      ),
    readFileString: (path) =>
      track(
        "readFileString",
        Effect.try(() => readFileSync(path, "utf8")),
      ),
    writeFileString: (path, data) =>
      track(
        "writeFileString",
        Effect.sync(() => writeFileSync(path, data)),
      ),
    makeDirectory: (path) =>
      track(
        "makeDirectory",
        Effect.try(() => mkdirSync(path, { recursive: true })),
      ),
    readDirectoryEntries: (dir) =>
      track(
        "readDirectoryEntries",
        Effect.try(() =>
          readdirSync(dir, { withFileTypes: true }).map((entry) => ({
            name: entry.name,
            type: entry.isDirectory() ? ("Directory" as const) : ("File" as const),
          })),
        ),
      ),
    remove: (path) =>
      track(
        "remove",
        Effect.try(() => rmSync(path, { recursive: true, force: true })),
      ),
  });
  return { layer: Layer.mergeAll(memory, Path.layer), ops };
};

interface FakeRemoteState {
  entries: Map<string, { dist: RemoteBuildCacheDistRecord; files: RemoteBuildCacheFile[] }>;
  restores: number;
  publishes: number;
}

const keyOf = (key: RemoteBuildCacheKey): string => `${key.member}|${key.envKey}|${key.inputHash}`;

interface FakeRemote extends RemoteBuildCache {
  readonly state: FakeRemoteState;
  corruptBytes: boolean;
}

function makeFakeRemote(seed?: FakeRemoteState["entries"]): FakeRemote {
  const state: FakeRemoteState = {
    entries: seed ? new Map(seed) : new Map(),
    restores: 0,
    publishes: 0,
  };
  const seam: FakeRemote = {
    state,
    corruptBytes: false,
    async restore(key: RemoteBuildCacheKey): Promise<RemoteBuildCacheHit | null> {
      state.restores += 1;
      const hit = state.entries.get(keyOf(key));
      if (!hit) return null;
      return {
        dist: hit.dist,
        files: hit.files.map((file) => ({
          path: file.path,
          bytes: seam.corruptBytes ? new TextEncoder().encode("corrupted") : file.bytes,
        })),
      };
    },
    async publish(input: {
      key: RemoteBuildCacheKey;
      dist: RemoteBuildCacheDistRecord;
      files: readonly RemoteBuildCacheFile[];
    }): Promise<void> {
      state.publishes += 1;
      state.entries.set(keyOf(input.key), { dist: input.dist, files: [...input.files] });
    },
  };
  return seam;
}

describe("contentHashStalenessOracle — golden judgement matrix", () => {
  it("fresh / dependency-stale / input-hash-mismatch / missing-dist / dist-hash-mismatch", async () => {
    const root = tmp("golden-root-");
    const libDir = makeMemberDir(root, "lib");
    const appDir = makeMemberDir(root, "app", { lib: "*" });
    const lib = member(libDir, "lib", []);
    const app = member(appDir, "app", ["lib"]);
    const { layer, ops } = fakeIoLayer();

    const oracle = contentHashStalenessOracle(root, [lib, app], { io: layer });

    expect(await judged(oracle, lib)).toEqual({
      stale: true,
      reason: "no-cache-entry",
      oracle: "content-hash",
    });
    expect(await judged(oracle, app)).toEqual({
      stale: true,
      reason: "no-cache-entry",
      oracle: "content-hash",
    });

    await oracle.recordBuilt?.(lib);
    await oracle.recordBuilt?.(app);

    const oracleAfterBuild = contentHashStalenessOracle(root, [lib, app], { io: layer });
    expect(await judged(oracleAfterBuild, app)).toEqual({
      stale: false,
      reason: null,
      oracle: "content-hash",
    });
    expect(await judged(oracleAfterBuild, lib)).toEqual({
      stale: false,
      reason: null,
      oracle: "content-hash",
    });
    expect(ops).toContain("writeFileString");
    expect(ops).toContain("readFileString");
    expect(ops).toContain("readDirectoryEntries");

    writeFileSync(join(libDir, "src", "index.ts"), "export const lib = 2;\n");
    expect(await judged(oracleAfterBuild, app)).toEqual({
      stale: true,
      reason: "dependency-stale:lib",
      oracle: "content-hash",
    });
    expect(await judged(oracleAfterBuild, lib)).toEqual({
      stale: true,
      reason: "input-hash-mismatch",
      oracle: "content-hash",
    });

    await oracleAfterBuild.recordBuilt?.(lib);
    writeFileSync(join(appDir, "src", "index.ts"), "export const app = 2;\n");
    expect(await judged(oracleAfterBuild, app)).toEqual({
      stale: true,
      reason: "dependency-stale:lib",
      oracle: "content-hash",
    });

    await oracleAfterBuild.recordBuilt?.(app);
    expect(await judged(oracleAfterBuild, app)).toEqual({
      stale: false,
      reason: null,
      oracle: "content-hash",
    });
    rmSync(join(appDir, "dist", "index.mjs"));
    expect(await judged(oracleAfterBuild, app)).toEqual({
      stale: true,
      reason: "missing-dist",
      oracle: "content-hash",
    });

    writeFileSync(join(appDir, "dist", "index.mjs"), "export const tampered = true;\n");
    expect(await judged(oracleAfterBuild, app)).toEqual({
      stale: true,
      reason: "dist-hash-mismatch",
      oracle: "content-hash",
    });
  });

  it("recordBuilt persists hash chains and dist records the verdicts consume", async () => {
    const root = tmp("golden-root-");
    const libDir = makeMemberDir(root, "lib");
    const appDir = makeMemberDir(root, "app", { lib: "*" });
    const lib = member(libDir, "lib", []);
    const app = member(appDir, "app", ["lib"]);
    const { layer } = fakeIoLayer();

    const oracle = contentHashStalenessOracle(root, [lib, app], { io: layer });
    await oracle.recordBuilt?.(lib);
    await oracle.recordBuilt?.(app);

    const cache = cacheOf(root);
    expect(Object.keys(cache.members).sort()).toEqual(["app", "lib"]);
    expect(cache.members.lib?.hash).toBeTruthy();
    expect(cache.members.lib?.selfHash).toBeTruthy();
    expect(cache.members.app?.deps).toEqual({ lib: cache.members.lib?.hash });
    expect(cache.members.app?.dist?.entry).toBe("dist/index.mjs");
    expect(cache.members.app?.dist?.anchorHash).toBeTruthy();
    expect(Object.keys(cache.members.app?.dist?.files ?? {}).sort()).toEqual(["dist/index.mjs"]);

    const judge = contentHashStalenessOracle(root, [lib, app], { io: layer });
    expect(await judged(judge, app)).toEqual({
      stale: false,
      reason: null,
      oracle: "content-hash",
    });
  });

  it("remote restore hit flips the verdict fresh and writes the cache through", async () => {
    const root = tmp("golden-root-");
    const libDir = makeMemberDir(root, "lib");
    const appDir = makeMemberDir(root, "app", { lib: "*" });
    const lib = member(libDir, "lib", []);
    const app = member(appDir, "app", ["lib"]);

    const publisher = makeFakeRemote();
    await contentHashStalenessOracle(root, [lib, app], { remote: publisher }).recordBuilt?.(lib);
    await contentHashStalenessOracle(root, [lib, app], { remote: publisher }).recordBuilt?.(app);

    rmSync(join(root, ".bos"), { recursive: true, force: true });
    rmSync(join(appDir, "dist"), { recursive: true, force: true });

    const remote = makeFakeRemote(publisher.state.entries);
    const { layer, ops } = fakeIoLayer();
    const warns: string[] = [];
    const oracle = contentHashStalenessOracle(root, [lib, app], {
      remote,
      io: layer,
      onWarn: (message) => warns.push(message),
    });
    expect(await judged(oracle, app)).toEqual({
      stale: false,
      reason: null,
      oracle: "content-hash",
    });
    expect(remote.state.restores).toBe(2);
    expect(cacheOf(root).members.lib?.hash).toBeTruthy();
    expect(existsSync(join(appDir, "dist", "index.mjs"))).toBe(true);
    expect(readFileSync(join(appDir, "dist", "index.mjs"), "utf8")).toBe(DIST_BYTES);
    expect(cacheOf(root).members.app?.hash).toBeTruthy();
    expect(ops).toContain("writeFileString");
  });

  it("a restore that fails verification is discarded and judged stale", async () => {
    const root = tmp("golden-root-");
    const libDir = makeMemberDir(root, "lib");
    const appDir = makeMemberDir(root, "app", { lib: "*" });
    const lib = member(libDir, "lib", []);
    const app = member(appDir, "app", ["lib"]);

    const publisher = makeFakeRemote();
    await contentHashStalenessOracle(root, [lib, app], { remote: publisher }).recordBuilt?.(lib);
    await contentHashStalenessOracle(root, [lib, app], { remote: publisher }).recordBuilt?.(app);

    rmSync(join(root, ".bos"), { recursive: true, force: true });
    rmSync(join(appDir, "dist"), { recursive: true, force: true });

    const remote = makeFakeRemote(publisher.state.entries);
    remote.corruptBytes = true;
    const warns: string[] = [];
    const oracle = contentHashStalenessOracle(root, [lib, app], {
      remote,
      onWarn: (message) => warns.push(message),
    });
    expect(await judged(oracle, app)).toEqual({
      stale: true,
      reason: "missing-dist",
      oracle: "content-hash",
    });
    expect(warns.some((message) => message.includes("failed verification"))).toBe(true);
    expect(existsSync(join(appDir, "dist", "index.mjs"))).toBe(false);
    expect(existsSync(join(root, ".bos", "build-cache.json"))).toBe(false);
  });
});
