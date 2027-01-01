import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { remark } from "remark";
import { commandFieldPlans } from "../packages/everything-dev/src/cli/flags";
import { renderCliReference } from "../packages/everything-dev/src/cli/reference";
import { cliCommandMeta } from "../packages/everything-dev/src/contract";
import {
  bosEnvRegistry,
  renderEnvReference,
} from "../packages/everything-dev/src/services/env-registry";

const rootDir = join(import.meta.dirname, "..");

const scanDirs = ["packages/everything-dev/src", "host/src", "packages/every-plugin/src"];
const tsFiles = (dir) => {
  const out = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, name.name);
    if (name.isDirectory()) out.push(...tsFiles(full));
    else if (/\.ts$/.test(name.name) && !/\.test\.|\.gen\./.test(name.name)) out.push(full);
  }
  return out;
};

const envRegistryGuard = () => {
  const registered = new Set(bosEnvRegistry.map((entry) => entry.name));
  const unknown = new Map();
  for (const dir of scanDirs) {
    const abs = join(rootDir, dir);
    if (!existsSync(abs)) continue;
    for (const file of tsFiles(abs)) {
      const source = readFileSync(file, "utf-8");
      for (const match of source.matchAll(/\bBOS_[A-Z][A-Z0-9_]*\b/g)) {
        const name = match[0];
        if (name.endsWith("_")) continue;
        if (registered.has(name)) continue;
        if (!unknown.has(name)) unknown.set(name, []);
        unknown.get(name).push(file.replace(`${rootDir}/`, ""));
      }
    }
  }
  if (unknown.size > 0) {
    for (const [name, files] of unknown) {
      console.error(`Unregistered env variable ${name} — read in ${files.join(", ")}`);
      console.error("Register it in packages/everything-dev/src/services/env-registry.ts");
    }
    return false;
  }
  return true;
};

const notesDir = join(rootDir, "packages/everything-dev/src/cli/notes");
const noteFiles = readdirSync(notesDir).filter(
  (name) => name.endsWith(".md") && !name.startsWith("_"),
);
const curatedNotes = Object.fromEntries(
  noteFiles.map((name) => [
    name.slice(0, -".md".length),
    readFileSync(join(notesDir, name), "utf-8").trim(),
  ]),
);
const skillTasks = readFileSync(join(notesDir, "_skill-tasks.md"), "utf-8").trim();

const orphanNoteGuard = () => {
  const keys = new Set(Object.keys(cliCommandMeta));
  const orphans = noteFiles.filter((name) => !keys.has(name.slice(0, -".md".length)));
  if (orphans.length > 0) {
    for (const name of orphans) {
      console.error(`Orphan note ${name} — no bos command with that key exists anymore`);
      console.error("Delete it or fold its content into the command's schema descriptions");
    }
    return false;
  }
  return true;
};

const notesExampleGuard = async () => {
  const known = new Set(
    Object.keys(cliCommandMeta).flatMap((key) =>
      commandFieldPlans(key)
        .filter((plan) => !plan.positional)
        .flatMap((plan) => [plan.name, ...(plan.alias ? [plan.alias] : [])]),
    ),
  );
  const unknown = new Map();
  for (const file of noteFiles) {
    const tree = remark().parse(readFileSync(join(notesDir, file), "utf-8"));
    for (const node of tree.children) {
      if (node.type !== "code" || node.lang !== "bash") continue;
      for (const token of String(node.value).matchAll(/(^|\s)--?([a-z][a-z0-9-]*)/g)) {
        const name = token[2];
        if (!name || name.includes("/")) continue;
        if (name === "yes" || known.has(name)) continue;
        unknown.set(name, file);
      }
    }
  }
  if (unknown.size > 0) {
    for (const [name, file] of unknown) {
      console.error(`Note ${file} uses --${name}, which no bos command defines`);
      console.error("Fix or delete the example — prose may not invent flags");
    }
    return false;
  }
  return true;
};

const PROSE_SCOPES = ["AGENTS.md", "README.md", "docs/book", "docs/agents", "docs/plans/README.md"];
const mdFiles = (scope) => {
  const out = [];
  const abs = join(rootDir, scope);
  if (!existsSync(abs)) return out;
  if (statSync(abs).isFile()) {
    return /\.md$/.test(abs) ? [{ rel: scope, abs }] : out;
  }
  for (const name of readdirSync(abs, { withFileTypes: true })) {
    const full = join(abs, name.name);
    if (name.isDirectory()) out.push(...mdFiles(join(scope, name.name)));
    else if (/\.md$/.test(name.name)) out.push({ rel: join(scope, name.name), abs: full });
  }
  return out;
};

const proseEnumerationGuard = async () => {
  const violations = [];
  for (const scope of PROSE_SCOPES) {
    for (const { rel, abs } of mdFiles(scope)) {
      const tree = remark().parse(readFileSync(abs, "utf-8"));
      for (const node of tree.children) {
        if (node.type !== "table") continue;
        const header = String(
          node.children[0]?.children.map((cell) => String(cell.value ?? "")) ?? [],
        );
        if (/--/.test(header)) continue;
        for (const row of node.children) {
          for (const cell of row.children) {
            if (/`--[a-z][a-z0-9-]*`/.test(String(cell.value ?? ""))) {
              violations.push(
                `${rel}: a table enumerates CLI flags — generate or point, do not restate`,
              );
              break;
            }
          }
        }
      }
    }
  }
  if (violations.length > 0) {
    for (const violation of violations) console.error(violation);
    return false;
  }
  return true;
};

const skillFrontmatter = [
  "---",
  "name: cli-reference",
  "description: Quick reference for all bos CLI commands — flags, options, environment settings, and links to detailed guidance in related skills. Use when any bos command comes up or the user needs a CLI overview.",
  "metadata:",
  '  sources: "packages/everything-dev/src/contract.ts,packages/everything-dev/src/cli/flags.ts,packages/everything-dev/src/services/env-registry.ts"',
  "---",
  "",
  '> **Config form:** the authored config is `bos.app.ts` (canonical, preferred when both exist). A legacy `bos.config.json` is still supported for older children. Where this doc says `bos.config.json` for the *local authored file*, read "the authored config". The published artifact on FastKV keeps the key name `bos.config.json`.',
  "",
].join("\n");

const ENV_NOTE = [
  "Generated from [`services/env-registry.ts`](../../packages/everything-dev/src/services/env-registry.ts) — the same registry that renders `.env.example`'s operator block. App-level secrets (`*_DATABASE_URL`, `BETTER_AUTH_SECRET`, `CORS_ORIGIN`) are declared by the authored config and documented in `.env.example`, not here.",
].join("\n");

const skillBody = () =>
  renderCliReference({
    curatedNotes,
    sections: "loop",
    title: "CLI Command Reference",
    intro:
      "The `bos` commands, front door first — the loop commands, everything else under **Advanced** — is `bos --help`. Flags and defaults are generated from the option schemas; the deep dives are curated.",
  }).replace(/^<!--[^>]*-->\n\n/, "");

const targets: ReadonlyArray<readonly [path: string, content: () => string]> = [
  ["docs/cli.md", () => renderCliReference({ curatedNotes })],
  [
    "packages/everything-dev/skills/cli-reference/catalog.md",
    () => renderCliReference({ curatedNotes }),
  ],
  [
    "packages/everything-dev/skills/cli-reference/SKILL.md",
    () => `${skillFrontmatter}${skillBody()}\n${skillTasks}\n`,
  ],
  ["docs/env-reference.md", () => renderEnvReference(ENV_NOTE)],
];

const check = process.argv.includes("--check");
if (
  !envRegistryGuard() ||
  !orphanNoteGuard() ||
  !(await notesExampleGuard()) ||
  !(await proseEnumerationGuard())
) {
  process.exit(1);
}
let dirty = 0;
for (const [relativePath, render] of targets) {
  const target = join(rootDir, relativePath);
  const next = render();
  if (!existsSync(target) || readFileSync(target, "utf-8") !== next) {
    if (check) {
      console.error(`Drift: ${relativePath} is stale. Run: pnpm run docs:gen`);
      dirty += 1;
      continue;
    }
    writeFileSync(target, next);
    console.log(`wrote ${relativePath}`);
  }
}
if (dirty > 0) process.exit(1);
