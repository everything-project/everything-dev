#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const BASELINE = "scripts/context-budget.baseline.json";
const CHARS_PER_TOKEN = 4;
const MAX_SKILL_BODY_LINES = 500;
const STEP_BYTES = 256;
const SKILL_BODY_PATTERN = /^packages\/[^/]+\/skills\/[^/]+\/SKILL\.md$/;
const SCOPE = [
  /^AGENTS\.md$/,
  /^CLAUDE\.md$/,
  /^GLOSSARY\.md$/,
  /^ui\/public\/llms\.txt$/,
  /^ui\/public\/skill\.md$/,
  /^docs\/agents\/[^/]+\.md$/,
  /^packages\/[^/]+\/skills\/[^/]+\/SKILL\.md$/,
];

const isBudgeted = (file) => SCOPE.some((pattern) => pattern.test(file));

const listFiles = () =>
  execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean)
    .filter(isBudgeted)
    .filter((file) => existsSync(file));

const readBaseline = () =>
  existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")).files : {};

const gitRun = (args) => {
  try {
    return execFileSync("git", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
  } catch {
    return null;
  }
};

export const headroom = (budget) =>
  budget === 0 ? 0 : Math.ceil(budget / STEP_BYTES) * STEP_BYTES;

const growth = (file) => {
  const base = gitRun(["merge-base", "origin/main", "HEAD"]);
  const diff = gitRun(["diff", "-U0", base ?? "HEAD", "--", file]);
  if (diff === null) return "";
  const ranges = [...diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)]
    .map((match) => {
      const start = Number(match[1]);
      const count = match[2] === undefined ? 1 : Number(match[2]);
      return count > 0 ? `${start}${count > 1 ? `–${start + count - 1}` : ""}` : "";
    })
    .filter(Boolean);
  return ranges.length > 0 ? ` — added lines ${ranges.join(", ")}` : "";
};

export const measureFiles = (files) =>
  Object.fromEntries(files.map((file) => [file, readFileSync(file, "utf8").length]));

export const skillBodyOverages = (files) =>
  files
    .filter((file) => SKILL_BODY_PATTERN.test(file))
    .map((file) => ({ file, lines: readFileSync(file, "utf8").split("\n").length }))
    .filter(({ lines }) => lines > MAX_SKILL_BODY_LINES);

export const evaluateCounts = (baselineFiles, current) => {
  const over = [];
  const added = [];
  for (const [file, bytes] of Object.entries(current)) {
    const budget = baselineFiles[file];
    if (budget === undefined) added.push({ file, bytes });
    else if (bytes > headroom(budget)) over.push({ file, bytes, budget });
  }
  const gone = Object.keys(baselineFiles).filter((file) => !(file in current));
  return { over, added, gone };
};

const tokens = (bytes) => Math.round(bytes / CHARS_PER_TOKEN);

const runCheck = () => {
  const baseline = readBaseline();
  const current = measureFiles(listFiles());
  const { over, added, gone } = evaluateCounts(baseline, current);
  for (const { file, bytes, budget } of over) {
    console.error(
      `✗ ${file}: ${bytes}B (~${tokens(bytes)} tok), budget ${budget}B (ceiling ${headroom(budget)}B, ~${tokens(headroom(budget))} tok) — grew ${bytes - budget}B${growth(file)}`,
    );
  }
  for (const { file, bytes } of added) {
    console.error(
      `✗ ${file}: ${bytes}B (~${tokens(bytes)} tok) — new agent-facing files start baselined`,
    );
  }
  for (const file of gone) {
    console.log(`- ${file}: no longer tracked (run --update to prune)`);
  }
  if (over.length + added.length > 0) {
    console.error(
      `\n${over.length + added.length} agent-facing file(s) over budget. ` +
        `Shrink the file (move content to a doc the agent loads on demand) ` +
        `or run \`pnpm run lint:context -- --update\` only to absorb a deliberate diet.`,
    );
    process.exitCode = 1;
    return;
  }
  const skillOverages = skillBodyOverages(listFiles());
  for (const { file, lines } of skillOverages) {
    console.error(
      `✗ ${file}: ${lines} lines — the Agent Skills spec caps skill bodies at ${MAX_SKILL_BODY_LINES} lines; move reference material to references/`,
    );
  }
  if (skillOverages.length > 0) {
    console.error(
      `\n${skillOverages.length} skill body(ies) over the ${MAX_SKILL_BODY_LINES}-line ceiling (agentskills.io/specification). ` +
        `Split the skill: keep the imperative flow in SKILL.md, move reference tables to references/ files.`,
    );
    process.exitCode = 1;
    return;
  }
  const total = Object.values(current).reduce((sum, bytes) => sum + bytes, 0);
  console.log(
    `context budget holds — ${Object.keys(current).length} file(s), ${total}B (~${tokens(total)} tok) across the owned agent surface`,
  );
};

const runUpdate = () => {
  const current = measureFiles(listFiles());
  const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(BASELINE, `${JSON.stringify({ files: sorted }, null, 2)}\n`);
  console.log(`wrote ${BASELINE} — ${Object.keys(sorted).length} file(s)`);
};

const runList = () => {
  const baseline = readBaseline();
  const current = measureFiles(listFiles());
  const rows = Object.entries(current).sort((a, b) => b[1] - a[1]);
  for (const [file, bytes] of rows) {
    const budget = baseline[file];
    const drift =
      budget === undefined ? " (unbaselined)" : bytes === budget ? "" : ` (budget ${budget}B)`;
    console.log(
      `${String(bytes).padStart(7)}B  ~${String(tokens(bytes)).padStart(5)} tok  ${file}${drift}`,
    );
  }
};

const MODES = ["--check", "--update", "--list"];

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const mode = argv.filter((arg) => MODES.includes(arg)).pop() ?? "--check";
  if (mode === "--check") runCheck();
  else if (mode === "--update") runUpdate();
  else if (mode === "--list") runList();
  else if (mode === "--help" || mode === "-h") {
    console.log(`usage: context-budget [--check | --update | --list]

  --check      fail when an owned agent-facing file grows past its baseline (default)
  --update     rewrite the baseline from the working tree (ratchet down only)
  --list       print every budgeted file with bytes and token estimates

Scope: AGENTS.md, CLAUDE.md, GLOSSARY.md, ui/public/{llms.txt,skill.md},
docs/agents/*.md, packages/*/skills/**/SKILL.md. Vendored .agents/skills and
generated child artifacts are not owned here. Skill bodies additionally obey the
Agent Skills spec ceiling of 500 lines (agentskills.io/specification).`);
  } else {
    console.error(`unknown mode ${mode} (use --check, --update, --list)`);
    process.exitCode = 2;
  }
}
