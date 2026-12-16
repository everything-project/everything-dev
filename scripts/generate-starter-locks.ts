#!/usr/bin/env node

/**
 * The release leg's starter-lock generator (#1458): scaffolds each starter
 * composition in the plan-067 matrix against the release's exact catalog,
 * installs it live, and writes the resolved pnpm-lock.yaml per composition —
 * the artifacts the release uploads so `bos init` can install
 * `--frozen-lockfile` with zero registry resolution.
 *
 * Runs AFTER the npm publish of the framework packages (the child installs
 * resolve the just-published versions from the registry) and BEFORE the
 * canonical `v<version>` release upload. The catalog drift gate — a lock
 * whose catalog rows disagree with `resolveExactCatalog` — fails the leg
 * loud, mirroring the composition-map guard.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { InitOptions } from "../packages/everything-dev/src/contract";
import { readFrameworkVersion } from "../packages/everything-dev/src/services/deploy/image";
import { resolveExactCatalog } from "../packages/everything-dev/src/services/deploy/platform-manifest";
import { openResolution } from "../packages/everything-dev/src/services/resolution/session";
import {
  removeStrayLockfiles,
  runPnpmInstall,
} from "../packages/everything-dev/src/services/scaffold/init";
import { InitFlowService } from "../packages/everything-dev/src/services/scaffold/init-flow";
import {
  STARTER_LOCK_MATRIX,
  starterCompositionOverrides,
} from "../packages/everything-dev/src/services/scaffold/starter-composition";
import { lockMatchesCatalog } from "../packages/everything-dev/src/services/scaffold/starter-lock";
import { writeWorkspaceCatalog } from "../packages/everything-dev/src/services/workspace/catalog";

const repoRoot = join(import.meta.dirname, "..");
const outIndex = process.argv.indexOf("--out");
const outDir = outIndex > -1 ? process.argv[outIndex + 1]! : join(tmpdir(), "starter-locks");

const parentConfig = await (async () => {
  const session = await openResolution({ cwd: repoRoot, env: "development" });
  if (!session?.config) {
    throw new Error(
      "the repo's own config does not resolve — the generator needs the parent shape",
    );
  }
  return session.config as Record<string, unknown>;
})();

const exactCatalog = resolveExactCatalog(repoRoot);
const frameworkVersion = readFrameworkVersion(repoRoot);
if (!frameworkVersion) {
  throw new Error("no framework version resolves from the repo — stage the release packages first");
}

const flow = await Effect.runPromise(Effect.provide(InitFlowService, InitFlowService.Live));

const failures: string[] = [];
const generated: string[] = [];

for (const entry of STARTER_LOCK_MATRIX) {
  const childDir = mkdtempSync(join(tmpdir(), `starter-lock-${entry.key}-`));
  const plugins = entry.composition === "full" ? ["template"] : [];
  const parentFixture = {
    ...parentConfig,
    plugins: {
      ...(parentConfig.plugins as Record<string, unknown> | undefined),
      template: { development: "local:plugins/_template" },
    },
  };

  let result: Awaited<ReturnType<typeof flow.run>>;
  try {
    result = await Effect.runPromise(
      flow.run({
        directory: childDir,
        account: "locks.near",
        domain: "locks.dev",
        extends: "bos://dev.everything.near/everything.dev",
        level: entry.level,
        overrides: starterCompositionOverrides(entry.composition),
        plugins,
        source: repoRoot,
        allowUnreleasedSource: true,
        parentConfig: parentFixture as InitOptions["parentConfig"],
        noInstall: true,
      } as InitOptions),
    );
  } catch (error) {
    failures.push(
      `${entry.key}: scaffold threw — ${error instanceof Error ? error.message : String(error)}`,
    );
    rmSync(childDir, { recursive: true, force: true });
    continue;
  }

  if (result.status !== "initialized") {
    failures.push(
      `${entry.key}: scaffold failed — ${result.error ?? JSON.stringify(result).slice(0, 300)}`,
    );
    rmSync(childDir, { recursive: true, force: true });
    continue;
  }

  writeWorkspaceCatalog(childDir, exactCatalog);
  removeStrayLockfiles(childDir);
  try {
    await runPnpmInstall(childDir);
  } catch (error) {
    failures.push(
      `${entry.key}: install failed — ${error instanceof Error ? error.message : String(error)}`,
    );
    rmSync(childDir, { recursive: true, force: true });
    continue;
  }

  const lockPath = join(childDir, "pnpm-lock.yaml");
  if (!existsSync(lockPath)) {
    failures.push(`${entry.key}: install produced no lockfile`);
    rmSync(childDir, { recursive: true, force: true });
    continue;
  }
  const lockYaml = readFileSync(lockPath, "utf-8");
  if (!lockMatchesCatalog(lockYaml, exactCatalog)) {
    failures.push(`${entry.key}: the resolved lock drifted from the release catalog`);
    if (process.env.BOS_KEEP_STARTER_LOCK_CHILD !== "1") {
      rmSync(childDir, { recursive: true, force: true });
    }
    continue;
  }

  mkdirSync(outDir, { recursive: true });
  const assetPath = join(outDir, `${entry.key}.pnpm-lock.yaml`);
  writeFileSync(assetPath, lockYaml, "utf-8");
  generated.push(assetPath);
  rmSync(childDir, { recursive: true, force: true });
}

if (failures.length > 0 || generated.length !== STARTER_LOCK_MATRIX.length) {
  for (const failure of failures) console.error(`[starter-locks] ${failure}`);
  if (failures.length === 0) {
    console.error("[starter-locks] the matrix did not fully resolve");
  }
  process.exit(1);
}

for (const file of generated) console.log(file);
console.log(
  `[starter-locks] ${generated.length} locks generated against release ${frameworkVersion}`,
);
