#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";

const BASELINE = "scripts/handler-print-budget.baseline.json";
const SCOPE = /^packages\/everything-dev\/src\/handlers\/[^/]+\.ts$/;
const PRINT_RE = /\bconsole\.(?:log|warn|error|info|debug)\(/g;

const readBaseline = () => (exists(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {});
const exists = (path) => {
  try {
    readFileSync(path);
    return true;
  } catch {
    return false;
  }
};

const countPrints = () => {
  const counts = {};
  const files = execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => SCOPE.test(file));
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const count = (source.match(PRINT_RE) ?? []).length;
    if (count > 0) counts[file] = count;
  }
  return counts;
};

const check = () => {
  const baseline = readBaseline();
  const counts = countPrints();
  let failed = false;
  for (const [file, count] of Object.entries(counts)) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) {
      failed = true;
      console.log(
        `✗ ${file}: ${count} console.* call(s), budget ${allowed} — handlers return notices; the CLI renders (#1635)`,
      );
    } else if (count < allowed) {
      console.log(
        `• ${file}: ${count} console.* call(s), budget ${allowed} (run --update to ratchet down)`,
      );
    }
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (failed) {
    console.log(
      "Mid-flow progress that must precede a blocking step is the one sanctioned class: keep it, say so in the handler's docblock, and raise the baseline deliberately in the same PR.",
    );
    process.exitCode = 1;
  } else {
    console.log(`✓ handler print budget holds (${total} sanctioned console.* call(s))`);
  }
};

const update = () => {
  const baseline = readBaseline();
  const counts = countPrints();
  const next = {};
  for (const [file, count] of Object.entries(counts)) {
    next[file] = Math.min(count, baseline[file] ?? 0);
  }
  writeFileSync(`${BASELINE}\n`, JSON.stringify(next, null, 2));
  console.log(`${relative(process.cwd(), BASELINE)} rewritten: ${JSON.stringify(next)}`);
};

const [mode = "--check"] = process.argv.slice(2);
if (mode === "--check") check();
else if (mode === "--update") update();
else {
  console.log("usage: node scripts/handler-print-budget.mjs [--check | --update]");
  process.exitCode = 2;
}
