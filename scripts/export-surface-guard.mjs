#!/usr/bin/env node
// Ratchet: exported symbols in everything-dev/src with zero word-hits outside
// their declaring file are surface nobody reads. Down-only via baseline JSON;
// entry-file surface is additionally pinned by the public-surface snapshot.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const BASELINE = "scripts/export-surface-guard.baseline.json";
const PKG = "packages/everything-dev";

const SKIP_DIRS = /(^|\/)(fixtures|__snapshots__|node_modules|dist)(\/|$)/;
const TEXT_RE = /\.(ts|tsx|mts|mjs|js|jsx|md|mdx|json|css|html)$/;

const tracked = execFileSync("git", ["ls-files", "-z"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter(Boolean)
  .filter((file) => existsSync(file));
const genFiles = tracked.length
  ? execFileSync(
      "find",
      [
        "ui/src",
        "packages",
        "host",
        "api",
        "-name",
        "*.gen.*",
        "-not",
        "-path",
        "*/node_modules/*",
        "-not",
        "-path",
        "*/dist/*",
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    )
      .split("\n")
      .filter(Boolean)
  : [];

const corpusFiles = [...new Set([...tracked, ...genFiles])].filter(
  (f) =>
    TEXT_RE.test(f) && !f.includes("CHANGELOG") && !f.startsWith("repos/") && !SKIP_DIRS.test(f),
);
const targetFiles = tracked.filter(
  (f) => f.startsWith(`${PKG}/src/`) && /\.(ts|tsx)$/.test(f) && !SKIP_DIRS.test(f),
);

const contents = new Map();
const read = (f) => {
  if (!contents.has(f)) {
    try {
      contents.set(f, readFileSync(f, "utf8"));
    } catch {
      contents.set(f, "");
    }
  }
  return contents.get(f);
};

const DECL_RE =
  /^export (?:declare )?(?:default )?(?:async )?(?:const|let|var|function|class|type|interface|enum)\s+(\w+)/;
const GROUP_RE = /^export (?:type )?\{([^}]*)\}/;

export const exportsOf = (file) => {
  const names = [];
  let inBlockComment = false;
  let inTemplate = false;
  for (const raw of read(file).split("\n")) {
    const line = raw.trim();
    if (inBlockComment) {
      if (line.includes("*/")) inBlockComment = false;
      continue;
    }
    if (line.startsWith("/*")) {
      if (!line.includes("*/")) inBlockComment = true;
      continue;
    }
    const ticks = (line.match(/`/g) ?? []).length;
    const wasTemplate = inTemplate;
    if (ticks % 2 === 1) inTemplate = !inTemplate;
    if (wasTemplate || (ticks % 2 === 1 && !wasTemplate)) {
      // Template-literal line (opening or inside): codegen files emit TS text,
      // so `export` declarations here are generated-output content, not this
      // file's surface. A DECL match before the opening backtick still counts.
      if (!wasTemplate) {
        const d = line.match(DECL_RE);
        if (d) names.push(d[1]);
      }
      continue;
    }
    const d = line.match(DECL_RE);
    if (d) {
      names.push(d[1]);
      continue;
    }
    const g = line.match(GROUP_RE);
    if (g) {
      for (const part of g[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)) {
        const as = part.split(/\s+as\s+/);
        names.push((as[1] ?? as[0]).replace(/^type\s+/, ""));
      }
    }
  }
  return names;
};

export const measure = () => {
  const names = new Set();
  const byFile = new Map();
  for (const file of targetFiles) {
    const list = exportsOf(file);
    byFile.set(file, list);
    for (const n of list) names.add(n);
  }
  const nameArr = [...names];
  if (nameArr.length === 0) return {};
  const altRe = new RegExp(`\\b(${nameArr.map((n) => n.replace(/\$/g, "\\$")).join("|")})\\b`, "g");
  const external = new Map(); // name -> Set(files referencing it)
  for (const f of corpusFiles) {
    const text = read(f);
    if (!text) continue;
    altRe.lastIndex = 0;
    for (let m = altRe.exec(text); m !== null; m = altRe.exec(text)) {
      if (!external.has(m[1])) external.set(m[1], new Set());
      external.get(m[1]).add(f);
    }
  }
  const counts = {};
  for (const [file, list] of byFile) {
    let unreferenced = 0;
    for (const n of list) {
      const refs = external.get(n);
      const onlySelf = !refs || [...refs].every((f) => f === file);
      if (onlySelf) unreferenced += 1;
    }
    if (unreferenced > 0) counts[file] = unreferenced;
  }
  return counts;
};

const readBaseline = () =>
  existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")).files : {};

const runCheck = () => {
  const baseline = readBaseline();
  const counts = measure();
  let over = 0;
  for (const [file, count] of Object.entries(counts)) {
    const budget = baseline[file] ?? 0;
    if (count > budget) {
      console.error(`✗ ${file}: ${count} unreferenced export(s), budget ${budget}`);
      over += 1;
    }
  }
  const shrunken = Object.entries(baseline).filter(
    ([file, budget]) => (counts[file] ?? 0) < budget,
  );
  if (over > 0) {
    console.error(`\nexport-surface ratchet failed — ${over} file(s) over budget.`);
    console.error(
      "Un-export or delete the symbols (update the snapshot for entry files in the same PR),",
    );
    console.error("or lower the baseline with `pnpm run lint:exports -- --update`.");
    process.exit(1);
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const baselineTotal = Object.values(baseline).reduce((a, b) => a + b, 0);
  console.log(
    `export-surface ratchet holds — ${total} unreferenced export(s) across ${Object.keys(counts).length} file(s)` +
      (shrunken.length > 0 ? ` (baseline can drop by ${baselineTotal - total}: run --update)` : ""),
  );
};

const runUpdate = () => {
  const baseline = readBaseline();
  const counts = measure();
  if (existsSync(BASELINE)) {
    const raised = Object.entries(counts).filter(([file, count]) => count > (baseline[file] ?? 0));
    if (raised.length > 0) {
      console.error("✗ ratchet is down-only — refusing to raise:");
      for (const [file, count] of raised)
        console.error(`  ${file}: ${baseline[file] ?? 0} → ${count}`);
      process.exit(1);
    }
  } else {
    console.log(
      "no baseline yet — creating one (first boot measures, later boots only ratchet down)",
    );
  }
  writeFileSync(BASELINE, `${JSON.stringify({ files: counts }, null, 2)}\n`);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(
    `export-surface baseline written — ${total} unreferenced export(s) across ${Object.keys(counts).length} file(s)`,
  );
};

const update = process.argv.includes("--update");
if (update) runUpdate();
else runCheck();
