#!/usr/bin/env node
// Effect toolchain gate (patched tsc/oxlint from npm artifacts): default (prepare)
// checks then repairs; --repair-local (hooks) repairs the patch in place, network-free
// by construction (reads only the prebuilt artifacts already in node_modules);
// --verify checks only and fails loud. The vendored Effect clone is opt-in: --with-effect-repo.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const EFFECT_REPO_URL = "https://github.com/Effect-TS/effect.git";
const effectRepo = join(root, "repos/effect");

const fail = (problems, remedy) => {
  console.error("error: the Effect toolchain in this checkout is not usable:");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(`fix it with:\n  ${remedy}`);
  process.exit(1);
};

const readEffectPin = () => {
  const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf-8");
  const match = workspace.match(/^ {2}effect: (\S+)\s*$/m);
  return match?.[1] ?? null;
};

const dirContainsFileEnding = (parent, dirPrefix, fileSuffix, subdirs = [""]) => {
  if (!existsSync(parent)) return false;
  for (const entry of readdirSync(parent)) {
    if (!entry.startsWith(dirPrefix)) continue;
    for (const subdir of subdirs) {
      try {
        for (const file of readdirSync(join(parent, entry, subdir))) {
          if (file.endsWith(fileSuffix)) return true;
        }
      } catch {}
    }
  }
  return false;
};

const patchMarkersPresent = () =>
  dirContainsFileEnding(join(root, "node_modules/@typescript"), "typescript-", "tsc.original", [
    "",
    "lib",
  ]) &&
  dirContainsFileEnding(join(root, "node_modules/@oxlint"), "binding-", ".node.original") &&
  dirContainsFileEnding(join(root, "node_modules/@oxlint-tsgolint"), "", "tsgolint.original");

const git = (args) => {
  try {
    return execFileSync("git", ["-C", effectRepo, ...args], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
};

const swapStagedClone = (staging) => {
  try {
    renameSync(staging, effectRepo);
  } catch (error) {
    if (!existsSync(join(effectRepo, ".git"))) throw error;
    rmSync(staging, { recursive: true, force: true });
  }
};

const cloneEffectRepo = (tag) => {
  const staging = join(root, `repos/effect.tmp-${process.pid}`);
  rmSync(staging, { recursive: true, force: true });
  execFileSync("git", ["clone", "--depth", "1", "--branch", tag, EFFECT_REPO_URL, staging], {
    cwd: root,
    stdio: "inherit",
  });
  swapStagedClone(staging);
};

const alignEffectRepo = (tag) => {
  const tagCommit = git(["rev-parse", "--verify", `${tag}^{commit}`]);
  if (tagCommit !== null && tagCommit === git(["rev-parse", "HEAD"])) return;
  try {
    execFileSync(
      "git",
      ["-C", effectRepo, "fetch", "--depth", "1", "origin", `refs/tags/${tag}:refs/tags/${tag}`],
      { stdio: "inherit" },
    );
    execFileSync("git", ["-C", effectRepo, "checkout", "--detach", tag], { stdio: "inherit" });
    return;
  } catch {
    console.error(
      `ensure-effect-toolchain: aligning repos/effect to ${tag} failed — trying a fresh clone`,
    );
  }
  const staging = join(root, `repos/effect.tmp-${process.pid}`);
  rmSync(staging, { recursive: true, force: true });
  try {
    execFileSync("git", ["clone", "--depth", "1", "--branch", tag, EFFECT_REPO_URL, staging], {
      cwd: root,
      stdio: "inherit",
    });
  } catch {
    rmSync(staging, { recursive: true, force: true });
    console.error(
      `ensure-effect-toolchain: could not align repos/effect to ${tag} — the existing clone is left in place; check network access to ${EFFECT_REPO_URL} and re-run \`pnpm run effect:repo\``,
    );
    process.exit(1);
  }
  rmSync(effectRepo, { recursive: true, force: true });
  swapStagedClone(staging);
};

const patchToolchain = () => {
  execFileSync(
    process.execPath,
    [join(root, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"), "patch", "--oxlint"],
    {
      cwd: root,
      stdio: "inherit",
    },
  );
};

const patchLockDir = join(root, ".bos/locks/effect-toolchain-patch");

const acquirePatchLock = () => {
  try {
    mkdirSync(patchLockDir, { recursive: false });
    return true;
  } catch {
    return false;
  }
};

const runPatchUnderLock = async () => {
  mkdirSync(join(root, ".bos/locks"), { recursive: true });
  const deadline = Date.now() + 60000;
  while (!acquirePatchLock()) {
    if (patchMarkersPresent()) return;
    if (Date.now() > deadline) {
      rmSync(patchLockDir, { recursive: true, force: true });
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  try {
    patchToolchain();
  } finally {
    rmSync(patchLockDir, { recursive: true, force: true });
  }
};

const withEffectRepo = process.argv.includes("--with-effect-repo");
const verifyOnly = process.argv.includes("--verify");
const repairLocal = process.argv.includes("--repair-local");

const problems = () => {
  const found = [];
  if (!existsSync(join(root, "node_modules/.bin/oxlint"))) {
    found.push("dependencies are not installed (node_modules/.bin/oxlint missing)");
  }
  if (!patchMarkersPresent()) {
    found.push("the effect-tsgo patch is absent from the installed oxlint/tsc binaries");
  }
  if (withEffectRepo && !existsSync(join(effectRepo, ".git"))) {
    found.push("repos/effect (the opt-in vendored Effect clone) is missing");
  }
  return found;
};

const VERIFY_REMEDY =
  "the toolchain is unhealthy — hooks verify only and never repair: run `pnpm install && pnpm run prepare`";
const PREPARE_REMEDY = `the repair ran but the checkout is still unhealthy — re-run \`pnpm run prepare\`; if the patch keeps failing check the catalog.effect pin in pnpm-workspace.yaml`;
const LOCAL_REMEDY = "pnpm install && pnpm run prepare";

const effectPin = readEffectPin();
if (withEffectRepo && effectPin === null) {
  fail(
    [
      "pnpm-workspace.yaml has no top-level catalog.effect pin — the vendored clone tag is undeterminable",
    ],
    LOCAL_REMEDY,
  );
}
const tag = `effect@${effectPin}`;

const initial = problems();
if (initial.length === 0) {
  if (withEffectRepo) alignEffectRepo(tag);
  process.exit(0);
}

const installMissing = initial.some((problem) => problem.startsWith("dependencies"));
if (installMissing) {
  fail(initial, LOCAL_REMEDY);
}

if (verifyOnly) {
  fail(initial, VERIFY_REMEDY);
}

if (repairLocal) {
  if (!patchMarkersPresent()) {
    try {
      await runPatchUnderLock();
    } catch {
      console.error(
        "ensure-effect-toolchain: effect-tsgo patch failed — re-checking health before giving up",
      );
    }
  }
  const remaining = problems();
  if (remaining.length === 0) {
    console.log("ensure-effect-toolchain: patched oxlint/tsc in place (no network)");
    process.exit(0);
  }
  fail(remaining, PREPARE_REMEDY);
}

console.log(
  `ensure-effect-toolchain: repairing ${initial.length} problem${initial.length === 1 ? "" : "s"}`,
);

const needsClone = initial.some((problem) => problem.startsWith("repos/effect"));
if (needsClone) {
  try {
    cloneEffectRepo(tag);
  } catch {
    console.error(
      "ensure-effect-toolchain: git clone failed — re-checking health before giving up",
    );
  }
}

if (!patchMarkersPresent()) {
  try {
    await runPatchUnderLock();
  } catch {
    console.error(
      "ensure-effect-toolchain: effect-tsgo patch failed — re-checking health before giving up",
    );
  }
}

const remaining = problems();
if (remaining.length === 0) {
  if (withEffectRepo) alignEffectRepo(tag);
  console.log("ensure-effect-toolchain: repaired — oxlint/tsc patched");
  process.exit(0);
}
fail(remaining, PREPARE_REMEDY);
