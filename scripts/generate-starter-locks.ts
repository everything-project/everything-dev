#!/usr/bin/env node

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
let installFailures = 0;
const generatedByIndex = new Map<number, string>();

const parentFixture = () => ({
  ...parentConfig,
  plugins: {
    ...(parentConfig.plugins as Record<string, unknown> | undefined),
    template: { development: "local:plugins/_template" },
  },
});

const generateLock = async (
  entry: (typeof STARTER_LOCK_MATRIX)[number],
  index: number,
): Promise<void> => {
  const childDir = mkdtempSync(join(tmpdir(), `starter-lock-${entry.key}-`));
  const plugins = entry.composition === "full" ? ["template"] : [];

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
        parentConfig: parentFixture() as InitOptions["parentConfig"],
        noInstall: true,
      } as InitOptions),
    );
  } catch (error) {
    failures.push(
      `${entry.key}: scaffold threw — ${error instanceof Error ? error.message : String(error)}`,
    );
    rmSync(childDir, { recursive: true, force: true });
    return;
  }

  if (result.status !== "initialized") {
    failures.push(
      `${entry.key}: scaffold failed — ${result.error ?? JSON.stringify(result).slice(0, 300)}`,
    );
    rmSync(childDir, { recursive: true, force: true });
    return;
  }

  writeWorkspaceCatalog(childDir, exactCatalog);
  removeStrayLockfiles(childDir);
  try {
    await runPnpmInstall(childDir);
  } catch (error) {
    installFailures += 1;
    failures.push(
      `${entry.key}: install failed — ${error instanceof Error ? error.message : String(error)}`,
    );
    rmSync(childDir, { recursive: true, force: true });
    return;
  }

  const lockPath = join(childDir, "pnpm-lock.yaml");
  if (!existsSync(lockPath)) {
    failures.push(`${entry.key}: install produced no lockfile`);
    rmSync(childDir, { recursive: true, force: true });
    return;
  }
  const lockYaml = readFileSync(lockPath, "utf-8");
  if (!lockMatchesCatalog(lockYaml, exactCatalog)) {
    failures.push(`${entry.key}: the resolved lock drifted from the release catalog`);
    if (process.env.BOS_KEEP_STARTER_LOCK_CHILD !== "1") {
      rmSync(childDir, { recursive: true, force: true });
    }
    return;
  }

  mkdirSync(outDir, { recursive: true });
  const assetPath = join(outDir, `${entry.key}.pnpm-lock.yaml`);
  writeFileSync(assetPath, lockYaml, "utf-8");
  generatedByIndex.set(index, assetPath);
  if (process.env.BOS_KEEP_STARTER_LOCK_CHILD !== "1") {
    rmSync(childDir, { recursive: true, force: true });
  }
};

const GENERATION_CONCURRENCY = 2;
const queue = [...STARTER_LOCK_MATRIX.entries()];
const workers = Array.from({ length: GENERATION_CONCURRENCY }, async () => {
  for (;;) {
    const next = queue.shift();
    if (next === undefined) return;
    await generateLock(next[1], next[0]);
  }
});
await Promise.all(workers);

const generated = STARTER_LOCK_MATRIX.map((_, index) => generatedByIndex.get(index)).filter(
  (file): file is string => file !== undefined,
);

if (failures.length > 0 || generated.length !== STARTER_LOCK_MATRIX.length) {
  for (const failure of failures) console.error(`[starter-locks] ${failure}`);
  if (failures.length === 0) {
    console.error("[starter-locks] the matrix did not fully resolve");
  }
  process.exit(installFailures > 0 && installFailures === failures.length ? 3 : 1);
}

for (const file of generated) console.log(file);
console.log(
  `[starter-locks] ${generated.length} locks generated against release ${frameworkVersion}`,
);
