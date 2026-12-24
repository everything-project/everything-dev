#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";

const BASELINE = "scripts/effect-handler-guard.baseline.json";
const EXTENSIONS = new Set([".ts", ".mts"]);
const SCOPE = /^(api\/src|plugins\/[^/]+\/src)\//;
const SKIP = [/\/__tests__\//, /\/tests\//, /\.(test|spec)\./];

const isRouteFile = (file) =>
  EXTENSIONS.has(extname(file)) && SCOPE.test(file) && !SKIP.some((pattern) => pattern.test(file));

const listFiles = () =>
  execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean)
    .filter(isRouteFile)
    .filter((file) => existsSync(file));

const lineIndex = (source) => {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
};

const lineAt = (starts, offset) => {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
};

const walk = (node, visit) => {
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "range" || key === "loc") {
      continue;
    }
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit);
    } else if (value && typeof value === "object") {
      walk(value, visit);
    }
  }
};

const propertyName = (member) =>
  member.type === "MemberExpression"
    ? (member.property?.name ?? member.property?.value)
    : undefined;

const isPlainFunction = (node) =>
  (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") &&
  !node.generator;

export const legacyHandlers = (source, filename = "fixture.ts") => {
  const parsed = parseSync(filename, source);
  const fatal = (parsed.errors ?? []).filter((error) => error.severity === "Error");
  if (fatal.length > 0) return { error: fatal[0].message, hits: [] };
  const starts = lineIndex(source);
  const hits = [];
  walk(parsed.program, (node) => {
    if (node.type !== "CallExpression") return;
    if (propertyName(node.callee) !== "handler") return;
    const arg = node.arguments[node.arguments.length - 1];
    if (arg && isPlainFunction(arg)) hits.push({ line: lineAt(starts, arg.start) });
  });
  return { error: null, hits };
};

export const evaluateCounts = (baselineFiles, current) => {
  const over = [];
  const added = [];
  for (const [file, count] of Object.entries(current)) {
    const budget = baselineFiles[file];
    if (budget === undefined) added.push({ file, count });
    else if (count > budget) over.push({ file, count, budget });
  }
  const gone = Object.keys(baselineFiles).filter((file) => !(file in current));
  return { over, added, gone };
};

const measure = (files) => {
  const counts = {};
  const detail = [];
  for (const file of files) {
    const { hits, error } = legacyHandlers(readFileSync(file, "utf8"), file);
    if (error) {
      detail.push({ file, line: 0, error });
      continue;
    }
    if (hits.length > 0) {
      counts[file] = hits.length;
      for (const hit of hits) detail.push({ file, line: hit.line, error: null });
    }
  }
  return { counts, detail };
};

const readBaseline = () =>
  existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")).files : {};

const runCheck = () => {
  const baseline = readBaseline();
  const { counts, detail } = measure(listFiles());
  const { over, added, gone } = evaluateCounts(baseline, counts);
  for (const { file, line } of detail.filter((row) => !row.error)) {
    console.log(`  ${file}:${line}`);
  }
  for (const { file, count, budget } of over) {
    console.error(`✗ ${file}: ${count} legacy handler(s), budget ${budget}`);
  }
  for (const { file, count } of added) {
    console.error(`✗ ${file}: ${count} legacy handler(s) — new files start at zero`);
  }
  for (const file of gone) {
    console.log(`- ${file}: no longer carries legacy handlers (run --update to prune)`);
  }
  if (over.length + added.length > 0) {
    console.error(
      `\n${over.length + added.length} file(s) over the handler ratchet. ` +
        `Write the route as \`.effect(function* ...)\` (or an async generator for streaming) ` +
        `or run \`pnpm run lint:handlers -- --update\` only to absorb a deliberate shrink.`,
    );
    process.exitCode = 1;
    return;
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(
    `handler ratchet holds — ${total} legacy handler(s) across ${Object.keys(counts).length} file(s)`,
  );
};

const runUpdate = () => {
  const { counts } = measure(listFiles());
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(BASELINE, `${JSON.stringify({ files: sorted }, null, 2)}\n`);
  console.log(`wrote ${BASELINE} — ${Object.keys(sorted).length} file(s)`);
};

const runList = () => {
  const { detail } = measure(listFiles());
  for (const row of detail) {
    if (row.error) console.error(`! ${row.file}: ${row.error}`);
    else console.log(`${row.file}:${row.line}`);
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
    console.log(`usage: effect-handler-guard [--check | --update | --list]

  --check      fail when a file exceeds its legacy-handler budget (default)
  --update     rewrite the baseline from the working tree (ratchet down only)
  --list       print every legacy handler with file:line for auditing

Legacy handler: a plain (non-generator) function passed to \`.handler(...)\`
in api/*/src or plugins/*/src. Route handlers are \`.effect(function* ...)\`;
streaming routes use async generators.`);
  } else {
    console.error(`unknown mode ${mode} (use --check, --update, --list)`);
    process.exitCode = 2;
  }
}
