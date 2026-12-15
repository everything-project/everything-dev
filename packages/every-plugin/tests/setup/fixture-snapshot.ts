import { cpSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const FIXTURE_DIST = join(__dirname, "../fixtures/test-plugin/dist");

export function snapshotFixtureDist(): string {
  if (!existsSync(FIXTURE_DIST)) {
    throw new Error(
      `fixture dist missing at ${FIXTURE_DIST} — run pnpm run build:test before the integration suite`,
    );
  }
  const snapshot = mkdtempSync(join(tmpdir(), "every-plugin-fixture-dist-"));
  cpSync(FIXTURE_DIST, snapshot, { recursive: true });
  return snapshot;
}
