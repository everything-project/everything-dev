import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseAllDocuments } from "yaml";
import type { OverrideSection } from "../../contract";
import type { StarterLevel } from "../../types";
import { fetchResponse } from "../../utils/http-client";
import { parseGitHubUrl } from "../resolution/init-source";
import { removeStrayLockfiles, runPnpmInstall } from "./init";
import { compositionFromOverrides, starterCompositionKey } from "./starter-composition";

export function starterLockCacheDir(): string {
  return join(homedir(), ".cache", "everything-dev", "templates", "locks");
}

const starterLockCachePath = (release: string, key: string, cacheDir?: string): string =>
  join(cacheDir ?? starterLockCacheDir(), release, `${key}.pnpm-lock.yaml`);

export function starterLockAssetUrl(
  repositoryUrl: string,
  release: string,
  key: string,
): string | null {
  const parsed = parseGitHubUrl(repositoryUrl);
  if (!parsed) return null;
  return `https://github.com/${parsed.owner}/${parsed.repo}/releases/download/v${release}/${key}.pnpm-lock.yaml`;
}

/** The lock's `catalogs.default` rows must equal the stamped catalog — the
 * frozen install only proves deterministic when the lock resolved against the
 * same rows the child's package specs name. pnpm 12 writes the lock as
 * multiple YAML documents with `{ specifier, version }` catalog rows; older
 * formats carry plain strings — both are read. */
export function lockCatalogRows(lockYaml: string): Record<string, string> | null {
  let docs: unknown[];
  try {
    docs = parseAllDocuments(lockYaml).map((doc) => doc.toJS());
  } catch {
    return null;
  }
  const rows: Record<string, string> = {};
  let sawCatalogs = false;
  for (const doc of docs) {
    const catalogs = (doc as { catalogs?: { default?: unknown } } | null)?.catalogs?.default;
    if (!catalogs || typeof catalogs !== "object") continue;
    sawCatalogs = true;
    for (const [name, entry] of Object.entries(catalogs)) {
      const version =
        typeof entry === "string"
          ? entry
          : entry !== null &&
              typeof entry === "object" &&
              typeof (entry as { version?: unknown }).version === "string"
            ? (entry as { version: string }).version
            : null;
      if (version === null) return null;
      rows[name] = version;
    }
  }
  return sawCatalogs ? rows : null;
}

/** The invariant the frozen install needs: every catalog row the lock names
 * must exist in the stamp, matching wherever the stamp pins an exact version.
 * pnpm prunes unused rows from the lock's catalogs section (absent rows are
 * unused, never drift), and non-semver stamp rows (git specs, ranges left
 * verbatim) resolve to tarball URLs or latest-in-range — informational, never
 * a drift verdict. */
const EXACT_SEMVER_SPEC = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const normalizeVersion = (version: string): string => version.replace(/^v/, "");

export function lockMatchesCatalog(lockYaml: string, catalog: Record<string, string>): boolean {
  const rows = lockCatalogRows(lockYaml);
  if (!rows || Object.keys(rows).length === 0) return false;
  for (const [name, resolved] of Object.entries(rows)) {
    const spec = catalog[name];
    if (spec === undefined) return false;
    if (!EXACT_SEMVER_SPEC.test(spec)) continue;
    if (normalizeVersion(resolved) !== normalizeVersion(spec)) return false;
  }
  return true;
}

async function fetchStarterLock(
  repositoryUrl: string,
  release: string,
  key: string,
  cacheDir?: string,
): Promise<string | null> {
  const cachePath = starterLockCachePath(release, key, cacheDir);
  if (existsSync(cachePath)) {
    try {
      return readFileSync(cachePath, "utf-8");
    } catch {
      rmSync(cachePath, { force: true });
    }
  }
  const url = starterLockAssetUrl(repositoryUrl, release, key);
  if (!url) return null;
  try {
    const response = await fetchResponse(url, { timeout: "30 seconds" });
    if (!response.ok) return null;
    const body = await response.text();
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, body, "utf-8");
    } catch {
      // an unwritable cache is a performance loss, never a spawn failure
    }
    return body;
  } catch {
    return null;
  }
}

export interface StarterInstallOutcome {
  /** true when the install ran against a verified prebuilt lock */
  frozen: boolean;
  compositionKey: string | undefined;
  notice?: string;
}

/**
 * The spawn's install leg (#1458): write the release's prebuilt lockfile for
 * the child's composition and install `--frozen-lockfile` — same release =
 * same lock = same tree, zero registry resolution. Any gap (no lock asset
 * published, lock/catalog drift, a failed frozen install) falls back to
 * today's live-resolution path with a notice — the fallback is the norm
 * until a release publishes its locks.
 */
export async function installScaffoldedChild(
  destination: string,
  opts: {
    repositoryUrl?: string;
    release?: string;
    level?: StarterLevel;
    overrides?: readonly OverrideSection[];
    catalog?: Record<string, string>;
    cacheDir?: string;
    spinner?: { message: (msg: string) => void };
    onNotice?: (line: string) => void;
  },
): Promise<StarterInstallOutcome> {
  const onNotice = opts.onNotice ?? (() => {});
  const composition = opts.overrides ? compositionFromOverrides(opts.overrides) : undefined;
  const key =
    opts.level !== undefined && composition
      ? starterCompositionKey(opts.level, composition)
      : undefined;

  const unfrozen = async (notice?: string): Promise<StarterInstallOutcome> => {
    if (notice) onNotice(`[init] ${notice}`);
    await runPnpmInstall(destination, { spinner: opts.spinner });
    return { frozen: false, compositionKey: key, ...(notice ? { notice } : {}) };
  };

  if (!opts.release || !opts.repositoryUrl || !key || !opts.catalog) {
    return unfrozen();
  }

  const lockYaml = await fetchStarterLock(opts.repositoryUrl, opts.release, key, opts.cacheDir);
  if (lockYaml === null) {
    return unfrozen(
      `no prebuilt starter lock on release v${opts.release} for ${key} — resolving live`,
    );
  }
  if (!lockMatchesCatalog(lockYaml, opts.catalog)) {
    return unfrozen(
      `the prebuilt starter lock for ${key} drifted from release v${opts.release}'s catalog — resolving live`,
    );
  }

  writeFileSync(join(destination, "pnpm-lock.yaml"), lockYaml, "utf-8");
  try {
    await runPnpmInstall(destination, { frozen: true, spinner: opts.spinner });
    return { frozen: true, compositionKey: key };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    removeStrayLockfiles(destination);
    return unfrozen(`the frozen install failed (${message}) — re-resolving live`);
  }
}

/** Test seam: an isolated scratch dir. */
export function makeStarterLockScratchDir(): string {
  return mkdtempSync(join(tmpdir(), "starter-lock-"));
}
