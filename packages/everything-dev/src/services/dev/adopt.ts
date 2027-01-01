import { createHash } from "node:crypto";
import { Effect, Layer, Option } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { MF_MANIFEST_FILENAME } from "every-plugin/build/artifact-names";
import { DEV_GENERATION_FILENAME, parseDevGeneration } from "every-plugin/dev-generation";
import { type Io, runIo } from "../platform/node-io";

/**
 * The backend dev-generation plane's shared primitives (issue #942, stack/2b
 * on the reconciler — ADR 0049's plane split): both dev adopters — the dev
 * session's supervisor (child replacement) and the dev host's serving plane
 * (in-process plugin reload) — key adoption on the same built-dist digest
 * and the same settle state machine.
 *
 * The generation identity is the CONTENT of the whole built dist, not
 * mtimes: a handler churn rewrites only the expose chunk
 * (`__federation_expose_plugin.js`), while the container bootstrap and the
 * MF manifest stay byte-identical — the churn harness's lesson, backend
 * shape. And mtime-only identity would adopt forever here: the supervisor's
 * child replacement runs one more full rspack build per adopt, and a no-op
 * rebuild rewrites byte-identical output (verified: two consecutive no-edit
 * builds hash identically). Content identity over the dist's JS files is
 * both loop-safe and strictly more precise — identical bytes ARE the same
 * generation, so there is nothing to adopt.
 */
/** The dev generation identity is the whole dist's JS content — see
 * `everything-dev/dev/adopt`. */

/** How often an adopter samples the watched workspaces. */
export const DEV_ADOPT_POLL_MS = 1_000;
/**
 * How long a new dist content must stay stable before it earns an adopt.
 * Deliberately longer than one rspack rebuild: a rebuild's PROGRESSIVE
 * states (old container + new expose chunk, etc.) are stable for over a
 * second, and adopting one means serving a half-rebuilt generation — and
 * the supervisor's replacement rebuilds again, making the next transient
 * another move. A settled tail past the rebuild's write window is what
 * makes "stable" mean "the build finished".
 */
export const DEV_ADOPT_SETTLE_MS = 3_000;

interface BuiltArtifactSample {
  readonly mtimeMs: number;
  readonly content: string;
}

/** A sampled dist: every watched file's content hash plus the dist-wide
 * content digest (the generation identity). Null when the workspace has no
 * built container (mid-build wipe, not built yet). */
export interface BackendDistSample {
  readonly digest: string;
  readonly newestMtimeMs: number;
  readonly files: ReadonlyMap<string, BuiltArtifactSample>;
}

/** The dist files that carry a serving generation: top-level JS chunks and
 * the MF manifest. Source maps and type artifacts are not serving. */
const SERVING_FILE = (name: string): boolean =>
  (name.endsWith(".js") || name === MF_MANIFEST_FILENAME) && !name.endsWith(".map");

const hashContent = (bytes: string): string =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 16);

export const distDigestOf = (sample: BackendDistSample | null): string =>
  sample?.digest ?? "missing";

/**
 * The shared digest-sampler core: a per-caller stat memo so only a changed
 * (mtime, size) stat re-hashes the file — steady-state polling costs one
 * listing + N stats — over a caller-supplied listing, all on the platform
 * `FileSystem`/`Path` services (ADR 0085: async seam → platform services)
 * so tests inject an in-memory layer through the shared io seam. Returns
 * null when the sampled tree is absent or fails the shape's keep-check.
 */
const createDigestSampler = (shape: {
  readonly list: Effect.Effect<Array<{ key: string; file: string }> | null, unknown, Io>;
  readonly keep?: (keys: readonly string[]) => boolean;
}): Effect.Effect<BackendDistSample | null, unknown, Io> => {
  const memo = new Map<string, { statKey: string; content: string }>();
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const entries = yield* shape.list;
    if (!entries) return null;
    const keys = entries.map((entry) => entry.key);
    if (shape.keep && !shape.keep(keys)) return null;

    let newestMtimeMs = 0;
    const digest = createHash("sha256");
    const files = new Map<string, BuiltArtifactSample>();
    const seen = new Set<string>();
    for (const entry of entries) {
      seen.add(entry.key);
      const info = yield* fs.stat(entry.file);
      const mtimeMs = Option.isSome(info.mtime) ? info.mtime.value.getTime() : 0;
      const statKey = `${mtimeMs}:${info.size}`;
      newestMtimeMs = Math.max(newestMtimeMs, mtimeMs);
      const cached = memo.get(entry.key);
      const content =
        cached && cached.statKey === statKey
          ? cached.content
          : hashContent(yield* fs.readFileString(entry.file));
      memo.set(entry.key, { statKey, content });
      files.set(entry.key, { mtimeMs, content });
      digest.update(`${entry.key}:${content}\n`);
    }
    for (const key of memo.keys()) {
      if (!seen.has(key)) memo.delete(key);
    }
    return {
      digest: digest.digest("hex").slice(0, 32),
      newestMtimeMs,
      files,
    };
  });
};

const walkSourceTree = (dir: string): Effect.Effect<string[], unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files: string[] = [];
    for (const entry of yield* fs.readDirectory(dir)) {
      const full = path.join(dir, entry);
      const info = yield* fs.stat(full);
      if (info.type === "Directory") {
        files.push(...(yield* walkSourceTree(full)));
      } else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
        files.push(full);
      }
    }
    return files;
  });

/**
 * The dev freshness coordinate for a backend workspace: the dist's serving
 * files (top-level JS chunks + the MF manifest), present only once the
 * container exists (`remoteEntry.js` is the built marker).
 */
export const createBackendDistSampler = (
  localPath: string,
): Effect.Effect<BackendDistSample | null, unknown, Io> =>
  createDigestSampler({
    list: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const distDir = path.join(localPath, "dist");
      const names = yield* fs.readDirectory(distDir).pipe(
        Effect.map((names) => names.filter(SERVING_FILE).sort()),
        Effect.catch(() => Effect.succeed(null)),
      );
      if (!names) return null;
      return names.map((name) => ({ key: name, file: path.join(distDir, name) }));
    }),
    keep: (keys) => keys.includes("remoteEntry.js"),
  });

/**
 * The source-tree sampler for unwatched units (#1104): the host runs
 * `tsx server.ts` directly, so its generation identity is the CONTENT of
 * the `src` tree's TypeScript files — the same content-identity rule and
 * stat-memo discipline as the dist sampler, walked recursively.
 */
export const createSourceSampler = (
  sourcePath: string,
): Effect.Effect<BackendDistSample | null, unknown, Io> =>
  createDigestSampler({
    list: Effect.gen(function* () {
      const files = yield* walkSourceTree(sourcePath).pipe(
        Effect.catch(() => Effect.succeed(null)),
      );
      return files === null ? null : files.sort().map((file) => ({ key: file, file }));
    }),
  });

/**
 * The builder's done-signal from `dist/dev-generation.json` (#1103): null
 * means no marker — the settle heuristic stays that unit's completion signal.
 */
export type DevBuildSignal = "ready" | "building" | null;

export const readDevBuildSignal = (localPath: string): Promise<DevBuildSignal> =>
  runIo(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const raw = yield* fs.readFileString(path.join(localPath, "dist", DEV_GENERATION_FILENAME));
      return yield* Effect.try(
        (): DevBuildSignal => parseDevGeneration(JSON.parse(raw))?.status ?? null,
      );
    }).pipe(Effect.catch(() => Effect.succeed(null))),
  );

/** One adopt decision: the unit moved to a new generation and the adopter
 * serves/replaces it. `generation` counts moves per unit — the boot build
 * is generation 0, the first adopted move is 1. */
interface AdoptMove {
  readonly key: string;
  readonly content: string;
  readonly generation: number;
}

interface AdoptServed {
  readonly content: string;
  readonly sample: BackendDistSample;
  readonly generation: number;
}

interface AdoptPending {
  readonly content: string;
  readonly firstSeenMs: number;
}

export interface AdoptState {
  readonly served: ReadonlyMap<string, AdoptServed>;
  readonly pending: ReadonlyMap<string, AdoptPending>;
}

export const initialAdoptState: AdoptState = {
  served: new Map(),
  pending: new Map(),
};

export interface AdoptObservation {
  readonly key: string;
  readonly sample: BackendDistSample | null;
  /** The `DevBuildSignal` at sample time. */
  readonly buildReady?: boolean;
}

interface AdvanceAdoptInput {
  readonly now: number;
  readonly settleMs: number;
  readonly observations: readonly AdoptObservation[];
}

/**
 * One settle step of the file-watcher state machine (issue #942): sample the
 * watched workspaces, and adopt a content change once it is safe — the
 * builder's ready marker (#1103) makes fresh content adopt immediately,
 * building content wait for the flip, and units without a marker fall back
 * to the settle window.
 *
 * Per unit: a missing dist clears pending (nothing to adopt, the old
 * generation keeps serving); content equal to the served generation clears
 * pending (same generation); a move updates the served generation and
 * increments the unit's counter — an adoption is owed exactly once per
 * content change, and a failed adopt re-owes on the next step.
 */
export const advanceAdopt = (
  state: AdoptState,
  input: AdvanceAdoptInput,
): { state: AdoptState; moves: readonly AdoptMove[] } => {
  const served = new Map(state.served);
  const pending = new Map(state.pending);
  const moves: AdoptMove[] = [];

  for (const observation of input.observations) {
    const { key, sample, buildReady } = observation;
    const content = distDigestOf(sample);
    const current = served.get(key);

    if (!sample || !current) {
      pending.delete(key);
      if (sample && !current) {
        served.set(key, {
          content,
          sample,
          generation: 0,
        });
      }
      continue;
    }

    if (current.content === content) {
      pending.delete(key);
      served.set(key, { ...current, sample });
      continue;
    }

    if (buildReady === false) {
      pending.delete(key);
      continue;
    }

    if (buildReady === true) {
      pending.delete(key);
      const generation = current.generation + 1;
      served.set(key, { content, sample, generation });
      moves.push({ key, content, generation });
      continue;
    }

    const waiting = pending.get(key);
    if (!waiting || waiting.content !== content) {
      pending.set(key, { content, firstSeenMs: input.now });
      continue;
    }
    if (input.now - waiting.firstSeenMs < input.settleMs) continue;

    pending.delete(key);
    const generation = current.generation + 1;
    served.set(key, { content, sample, generation });
    moves.push({ key, content, generation });
  }

  return { state: { served, pending }, moves };
};
