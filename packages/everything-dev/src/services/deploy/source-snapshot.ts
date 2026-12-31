import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

/**
 * The git-mirror adapter's manual path (ADR 0079 ticket 10, stub per the
 * ticket): read a checkout's authored surface into a source snapshot — the
 * authored config plus every tracked-looking file — for `bos source push`
 * to put as a content-addressed snapshot. A GitHub App adapter can replace
 * the walk later; the produced shape is the contract.
 */

const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".bos",
  ".turbo",
  ".next",
  "dist",
  "build",
  "coverage",
  ".pnpm-store",
]);

const SKIPPED_FILE_PATTERN =
  /(^\.env|\.log$|\.pem$|pnpm-lock\.yaml$|package-lock\.json$|yarn\.lock$|bun\.lockb?$)/;

const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

export class SourceSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceSnapshotError";
  }
}

interface SourceSnapshotFile {
  readonly path: string;
  readonly contentBase64: string;
}

interface SourceSnapshot {
  readonly config: string;
  readonly files: readonly SourceSnapshotFile[];
  readonly skipped: readonly string[];
}

const walk = async (
  root: string,
  relative: string,
  files: SourceSnapshotFile[],
  skipped: string[],
  totalBytes: { value: number },
): Promise<void> => {
  const absolute = relative === "" ? root : path.join(root, relative);
  const entries = await readdir(absolute, { withFileTypes: true });
  for (const entry of entries) {
    const entryRelative = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      await walk(root, entryRelative, files, skipped, totalBytes);
      continue;
    }
    if (!entry.isFile()) continue;
    if (SKIPPED_FILE_PATTERN.test(entry.name)) {
      skipped.push(entryRelative);
      continue;
    }
    const info = await stat(path.join(root, entryRelative));
    if (info.size > MAX_FILE_BYTES) {
      skipped.push(`${entryRelative} (over ${MAX_FILE_BYTES} bytes)`);
      continue;
    }
    if (totalBytes.value + info.size > MAX_TOTAL_BYTES) {
      throw new SourceSnapshotError(
        `Checkout exceeds the ${MAX_TOTAL_BYTES}-byte snapshot cap at ${entryRelative}`,
      );
    }
    const bytes = await readFile(path.join(root, entryRelative));
    totalBytes.value += bytes.byteLength;
    files.push({ path: entryRelative, contentBase64: bytes.toString("base64") });
  }
};

/**
 * Read the checkout's authored surface: `bos.app.ts` (the config leg) plus
 * every non-ignored file. Fails loud when the authored config is missing —
 * a snapshot without its config leg is not a snapshot.
 */
export const readSourceSnapshot = async (projectDir: string): Promise<SourceSnapshot> => {
  const configPath = path.join(projectDir, "bos.app.ts");
  let config: string;
  try {
    config = await readFile(configPath, "utf8");
  } catch {
    throw new SourceSnapshotError(`No authored config at ${configPath} — not a project directory`);
  }
  const files: SourceSnapshotFile[] = [];
  const skipped: string[] = [];
  const totalBytes = { value: 0 };
  await walk(projectDir, "", files, skipped, totalBytes);
  return { config, files, skipped };
};
