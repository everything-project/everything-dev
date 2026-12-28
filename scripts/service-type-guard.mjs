#!/usr/bin/env node
// Class-style Context.Service tags are self-referential (the class is its own
// `Self` type parameter), so `InstanceType<typeof Tag>` collapses to `any` —
// the service shape is extracted through the `Service` phantom instead:
// `(typeof Tag)["Service"]`. This guard flags `InstanceType<typeof X>` where X
// resolves to a class-style service (declared locally, aliased, or imported),
// so the `any` hole stays closed. See docs/agents/effect-patterns.md.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";

const BASELINE = "scripts/service-type-guard.baseline.json";
const EXTENSIONS = new Set([".ts", ".mts", ".tsx"]);
const SKIP = [/\.gen\./, /(^|\/)repos\//];
const CANDIDATES = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];
const ROUNDS = 8;

const isScoped = (file) =>
  EXTENSIONS.has(extname(file)) && !SKIP.some((pattern) => pattern.test(file));

const listFiles = () =>
  execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean)
    .filter(isScoped)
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

const identifierName = (node) => (node?.type === "Identifier" ? node.name : undefined);

const isContextServiceSuperclass = (superClass) => {
  const outer = superClass?.callee ?? superClass;
  const inner = outer?.callee ?? outer;
  return (
    inner?.type === "MemberExpression" &&
    identifierName(inner.object) === "Context" &&
    identifierName(inner.property) === "Service"
  );
};

const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const relativeSpecifier = (file, spec) => {
  if (!spec.startsWith(".")) return null;
  const base = normalize(join(dirname(file), spec));
  for (const candidate of CANDIDATES) {
    const probed = `${base}${candidate}`;
    if (isFile(probed)) return probed;
  }
  return null;
};

const packageSpecifier = (spec) => {
  const scoped = spec.match(/^(@[\w.-]+\/[\w.-]+)\/(.+)$/);
  const name = scoped ? scoped[1] : spec.match(/^([\w.-]+)\/(.+)$/)?.[1];
  const sub = scoped ? scoped[2] : spec.match(/^[\w.-]+\/(.+)$/)?.[1];
  if (!name || !sub) return null;
  const root = normalize(join("packages", name.replaceAll("/", "-"), "src"));
  for (const candidate of CANDIDATES) {
    const probed = join(root, `${sub}${candidate}`);
    if (isFile(probed)) return probed;
  }
  return null;
};

const resolveTarget = (file, spec) => relativeSpecifier(file, spec) ?? packageSpecifier(spec);

// One indexed scan: per file, the declared service classes, the import
// bindings, the alias declarators, the exported names, and the barrel
// re-export clauses.
const scan = (files) => {
  const files_ = new Set(files);
  const declared = new Map();
  const imports = new Map();
  const aliases = new Map();
  const exportedNames = new Map();
  const reexports = new Map();
  for (const file of files) {
    const parsed = parseSync(file, readFileSync(file, "utf8"));
    if ((parsed.errors ?? []).some((error) => error.severity === "Error")) continue;
    declared.set(file, new Set());
    imports.set(file, []);
    aliases.set(file, []);
    exportedNames.set(file, new Set());
    reexports.set(file, []);
    walk(parsed.program, (node) => {
      if (
        node.type === "ClassDeclaration" &&
        node.id?.name &&
        isContextServiceSuperclass(node.superClass)
      ) {
        declared.get(file).add(node.id.name);
      }
      if (node.type === "VariableDeclarator" && node.id?.name && node.init?.type === "Identifier") {
        aliases.get(file).push({ name: node.id.name, init: node.init.name });
      }
      if (node.type === "ImportDeclaration" && node.source?.value) {
        const target = resolveTarget(file, node.source.value);
        if (target && files_.has(target)) {
          for (const specifier of node.specifiers ?? []) {
            imports.get(file).push({
              local: specifier.local?.name,
              imported: specifier.imported?.name ?? specifier.local?.name,
              target,
            });
          }
        }
      }
      if (node.type === "ExportNamedDeclaration") {
        if (node.declaration) {
          const name = node.declaration.id?.name ?? node.declaration.declarations?.[0]?.id?.name;
          if (name) exportedNames.get(file).add(name);
        } else if (node.source) {
          const target = resolveTarget(file, node.source.value);
          for (const specifier of node.specifiers ?? []) {
            reexports.get(file).push({
              exported: specifier.exported?.name ?? specifier.local?.name,
              imported: specifier.local?.name,
              target: target && files_.has(target) ? target : null,
            });
          }
        } else {
          for (const specifier of node.specifiers ?? []) {
            exportedNames.get(file).add(specifier.exported?.name ?? specifier.local?.name);
          }
        }
      }
    });
  }
  return { declared, imports, aliases, exportedNames, reexports };
};

// Resolve each file's service names to a fixpoint: declared classes seed the
// set; imports, aliases, and barrel re-exports propagate it.
const resolveServices = (files, scan0) => {
  const resolved = new Map(files.map((file) => [file, new Set(scan0.declared.get(file))]));
  for (let round = 0; round < ROUNDS; round += 1) {
    let changed = false;
    for (const file of files) {
      const own = resolved.get(file);
      for (const binding of scan0.imports.get(file) ?? []) {
        if (resolved.get(binding.target)?.has(binding.imported) && !own.has(binding.local)) {
          own.add(binding.local);
          changed = true;
        }
      }
      for (const alias of scan0.aliases.get(file) ?? []) {
        if (own.has(alias.init) && !own.has(alias.name)) {
          own.add(alias.name);
          changed = true;
        }
      }
      for (const reexport of scan0.reexports.get(file) ?? []) {
        if (
          reexport.target &&
          resolved.get(reexport.target)?.has(reexport.imported) &&
          !own.has(reexport.exported)
        ) {
          own.add(reexport.exported);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return resolved;
};

const measure = (files) => {
  const resolved = resolveServices(files, scan(files));
  const counts = {};
  const detail = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const parsed = parseSync(file, source);
    if ((parsed.errors ?? []).some((error) => error.severity === "Error")) {
      detail.push({ file, line: 0, error: "parse error" });
      continue;
    }
    const starts = lineIndex(source);
    const local = resolved.get(file);
    walk(parsed.program, (node) => {
      if (
        node.type === "TSTypeReference" &&
        identifierName(node.typeName) === "InstanceType" &&
        node.typeArguments?.params?.[0]?.type === "TSTypeQuery"
      ) {
        const queried = identifierName(node.typeArguments.params[0].exprName);
        if (queried && local.has(queried)) {
          counts[file] = (counts[file] ?? 0) + 1;
          detail.push({ file, line: lineAt(starts, node.start), error: null });
        }
      }
    });
  }
  return { counts, detail };
};

const readBaseline = () =>
  isFile(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")).files : {};

const evaluateCounts = (baselineFiles, current) => {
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

const runCheck = () => {
  const baseline = readBaseline();
  const { counts, detail } = measure(listFiles());
  const { over, added } = evaluateCounts(baseline, counts);
  for (const { file, line } of detail.filter((row) => !row.error)) {
    console.log(`  ${file}:${line}`);
  }
  for (const { file, count, budget } of over) {
    console.error(`✗ ${file}: ${count} InstanceType-on-service-tag use(s), budget ${budget}`);
  }
  for (const { file, count } of added) {
    console.error(
      `✗ ${file}: ${count} InstanceType-on-service-tag use(s) — extract via (typeof Tag)["Service"]`,
    );
  }
  if (over.length + added.length > 0) {
    console.error(
      `\n${over.length + added.length} file(s) over the service-type ratchet. ` +
        `InstanceType of a class-style Context.Service tag is any (the tag is its own ` +
        `Self parameter) — extract the shape via (typeof Tag)["Service"] instead. ` +
        `See docs/agents/effect-patterns.md.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log("service-type guard holds — no InstanceType on Context.Service tags");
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

export { measure, packageSpecifier, resolveServices, resolveTarget, scan };

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const mode = argv.filter((arg) => MODES.includes(arg)).pop() ?? "--check";
  if (mode === "--check") runCheck();
  else if (mode === "--update") runUpdate();
  else if (mode === "--list") runList();
  else if (mode === "--help" || mode === "-h") {
    console.log(`usage: service-type-guard [--check | --update | --list]

  --check      fail when a file exceeds its InstanceType-on-service-tag budget (default)
  --update     rewrite the baseline from the current tree
  --list       print every violation site`);
  }
}
