import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import type { BosConfigInput } from "../../types";
import { computeSri } from "../verify/engine";
import { collectRemoteDescriptors } from "./rollback";
import type { DistFile } from "./storage";

/**
 * Differential bundle uploads (skip-unchanged): the previous deploy's version
 * manifest carries the dist's full per-file SRI map (`files`), so the next
 * deploy hashes its local dist, diffs against that map, and re-uploads only
 * new or changed files. Content-hashed dist filenames make an unchanged chunk
 * byte-identical, so a typical redeploy ships a handful of files instead of
 * the whole tree.
 *
 * Correctness: a skip requires (path, sha384) to match the previous
 * **server-computed** SRI map — client hashes decide only what to skip; the
 * published manifest keeps carrying the server-computed values. Any failure
 * to resolve the previous map (no pointer, fetch failed, SRI mismatch, manifest
 * predates `files`) degrades to a full upload.
 */

export interface PreviousPin {
  manifest: string;
  integrity: string;
  /** the dual-write leg's registry manifest digest (ticket 18 step 2) —
   * present once `BOS_OCI_REGISTRY` is configured; absent on legacy-only
   * deploy states, so the field is optional and old state files stay valid */
  ociManifestDigest?: string;
}

interface DeployStateFile {
  version: 1;
  /** key: `<account>/<gateway>`, then workspace key → pin */
  apps: Record<string, Record<string, PreviousPin>>;
}

const BUNDLE_BASE_PATTERN = /\/bundles\/([^/]+)\/([^/]+)\/([^/]+)\/$/;

export function workspaceKeyOfBase(base: string): string | null {
  const match = BUNDLE_BASE_PATTERN.exec(`${base.replace(/\/$/, "")}/`);
  return match ? match[3]! : null;
}

/** The sha384 SRI the storage route would compute for these bytes. */
export function localObjectIntegrity(bytes: Uint8Array): string {
  return computeSri(bytes);
}

export function localSriMap(files: DistFile[]): Record<string, string> {
  return Object.fromEntries(files.map((file) => [file.path, localObjectIntegrity(file.bytes)]));
}

const deployStatePath = (path: Path.Path, configDir: string) =>
  path.join(configDir, ".bos", "deploy-state.json");

/** The local deploy-state pointer — a malformed or absent file reads as the
 * empty state (the pointer is an optimization over the published pins). */
export const readDeployState = (
  configDir: string,
): Effect.Effect<DeployStateFile, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = deployStatePath(path, configDir);
    const readOrEmpty = Effect.orElseSucceed((): DeployStateFile => ({ version: 1, apps: {} }));
    const parsed = yield* Effect.gen(function* () {
      if (!(yield* fs.exists(file))) return null;
      const raw = yield* fs.readFileString(file, "utf8");
      return yield* Effect.try({
        try: () => JSON.parse(raw) as Partial<DeployStateFile>,
        catch: (cause) => cause,
      });
    }).pipe(
      Effect.flatMap((parsed) =>
        parsed !== null &&
        parsed.version === 1 &&
        typeof parsed.apps === "object" &&
        parsed.apps !== null
          ? Effect.succeed({ version: 1, apps: parsed.apps as DeployStateFile["apps"] })
          : Effect.succeed({ version: 1, apps: {} }),
      ),
      readOrEmpty,
    );
    if (parsed.version !== 1 || typeof parsed.apps !== "object" || parsed.apps === null) {
      return { version: 1, apps: {} };
    }
    return { version: 1, apps: parsed.apps as DeployStateFile["apps"] };
  });

const writeDeployState = (
  configDir: string,
  state: DeployStateFile,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = deployStatePath(path, configDir);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, `${JSON.stringify(state, null, 2)}\n`);
  });

export const upsertDeployStatePins = (
  configDir: string,
  account: string,
  gateway: string,
  pins: Record<string, PreviousPin>,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const state = yield* readDeployState(configDir);
    const appKey = `${account}/${gateway}`;
    state.apps[appKey] = { ...state.apps[appKey], ...pins };
    yield* writeDeployState(configDir, state);
  });

/** Previous pins by workspace key, from the local deploy-state pointer. */
export const pinsFromDeployState = (
  configDir: string,
  account: string,
  gateway: string,
): Effect.Effect<Record<string, PreviousPin>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.map(readDeployState(configDir), (state) => state.apps[`${account}/${gateway}`] ?? {});

/** Previous pins by workspace key, from the published config's remote pins. */
export function digestsFromPublishedConfig(
  config: BosConfigInput,
  account: string,
  gateway: string,
): Record<string, PreviousPin> {
  const pins: Record<string, PreviousPin> = {};
  for (const ref of collectRemoteDescriptors(config)) {
    const workspace = workspaceKeyOfBase(ref.base);
    const nsMatch = BUNDLE_BASE_PATTERN.exec(`${ref.base.replace(/\/$/, "")}/`);
    if (!workspace || !nsMatch || nsMatch[1] !== account || nsMatch[2] !== gateway) continue;
    pins[workspace] = ref.digest;
  }
  return pins;
}

interface WorkspaceDiff {
  /** files that must be uploaded (new or changed) */
  upload: DistFile[];
  /** number of files skipped because the previous manifest holds identical bytes */
  skipped: number;
}

export function diffWorkspaceFiles(
  files: DistFile[],
  localSri: Record<string, string>,
  prevFiles: Record<string, string>,
): WorkspaceDiff {
  const upload: DistFile[] = [];
  let skipped = 0;
  for (const file of files) {
    if (prevFiles[file.path] !== undefined && prevFiles[file.path] === localSri[file.path]) {
      skipped += 1;
      continue;
    }
    upload.push(file);
  }
  return { upload, skipped };
}

/**
 * The manifest's merged per-file map for this deploy: uploaded files carry the
 * server-computed SRI from the upload response; skipped files carry the
 * previous manifest's server-computed SRI (byte-identical to the local hash by
 * the skip decision). Files that left the dist carry nothing.
 */
export function mergedFileIntegrity(
  files: DistFile[],
  uploadedIntegrity: Record<string, string>,
  prevFiles: Record<string, string> | undefined,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const file of files) {
    const uploaded = uploadedIntegrity[file.path];
    if (uploaded) {
      merged[file.path] = uploaded;
      continue;
    }
    const carried = prevFiles?.[file.path];
    if (carried) merged[file.path] = carried;
  }
  return merged;
}
