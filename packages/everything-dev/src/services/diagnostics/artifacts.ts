import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CompositionLockfile,
  lockfilePath,
  lockfilePointerDigest,
  parseLockfile,
} from "../lockfile/schema";

/**
 * The one reader for the frozen-composition artifacts (ADR 0080 L1):
 * `bos.lock.json` and `.bos/generated/composition-map.json`.
 */

export interface CompositionMapRoute {
  readonly path: string | null;
  readonly owner: string;
  readonly mount: string;
}

export interface CompositionMapSource {
  readonly key: string;
  readonly source: "local" | "remote";
}

export interface CompositionMap {
  readonly routes: readonly CompositionMapRoute[];
  readonly declined: readonly {
    owner: string;
    id: string;
    cause: string;
    mount?: string;
    detail: string;
  }[];
  readonly sources: readonly CompositionMapSource[];
}

export interface CompositionArtifacts {
  readonly lock: CompositionLockfile | null;
  readonly lockPointerDigest: string | null;
  readonly map: CompositionMap | null;
}

export function compositionArtifacts(projectDir: string): CompositionArtifacts {
  const lockPath = lockfilePath(projectDir);
  const lock = existsSync(lockPath) ? parseLockfile(readFileSync(lockPath, "utf8")) : null;
  const mapPath = join(projectDir, ".bos", "generated", "composition-map.json");
  let map: CompositionMap | null = null;
  if (existsSync(mapPath)) {
    try {
      const parsed = JSON.parse(readFileSync(mapPath, "utf8")) as Partial<CompositionMap>;
      map = {
        routes: Array.isArray(parsed.routes) ? parsed.routes : [],
        declined: Array.isArray(parsed.declined)
          ? parsed.declined.map((claim) => ({
              owner: String(claim?.owner ?? ""),
              id: String(claim?.id ?? ""),
              cause: String(claim?.cause ?? ""),
              ...(typeof claim?.mount === "string" ? { mount: claim.mount } : {}),
              detail: String(claim?.detail ?? ""),
            }))
          : [],
        sources: Array.isArray(parsed.sources)
          ? parsed.sources
              .filter(
                (source): source is CompositionMapSource =>
                  typeof source?.key === "string" &&
                  (source.source === "local" || source.source === "remote"),
              )
              .map((source) => ({ key: source.key, source: source.source }))
          : [],
      };
    } catch {
      map = null;
    }
  }
  return {
    lock,
    lockPointerDigest: lock ? lockfilePointerDigest(lock) : null,
    map,
  };
}
