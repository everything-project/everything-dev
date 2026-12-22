/**
 * The two-sided SSR external probe (plan 124 step 6): the build-time half of
 * the host's boot asserts. Side one — no SSR chunk embeds a UI singleton
 * (the containers consume the host process's copies at share time; an
 * embedded copy is a split module graph waiting to happen). Side two — every
 * externalized name in the emitted SSR bytes resolves from a cwd-anchored
 * require, the same resolution the runtime will perform. A build that fails
 * either side is broken before it ships, not at a container's first load.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describeCause } from "../remote-runtime/errors";

/** A bundled react-family copy registers these symbols inside its own bytes;
 * chunks that only import react externally never contain them. */
const UI_SINGLETON_EMBED_MARKERS = [
  { label: "react", pattern: /Symbol\.for\(\s*["']react\.element["']\s*\)/ },
  { label: "react-dom", pattern: /Symbol\.for\(\s*["']react\.portal["']\s*\)/ },
] as const;

const SPECIFIER_PATTERNS = [
  /\brequire\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\(\s*["']([^"']+)["']\s*\)/g,
] as const;

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);

function collectJsFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (JS_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf(".")))) {
        files.push(path);
      }
    }
  };
  walk(root);
  return files;
}

export function assertNoUiSingletonEmbed(distRoot: string): void {
  const offenders: string[] = [];
  for (const file of collectJsFiles(distRoot)) {
    const content = readFileSync(file, "utf8");
    for (const marker of UI_SINGLETON_EMBED_MARKERS) {
      if (marker.pattern.test(content)) {
        offenders.push(`  ${file} embeds ${marker.label}`);
      }
    }
  }
  if (offenders.length > 0) {
    throw new Error(
      `[ssr-probe] the SSR bundle embeds UI singletons that must come from the host's shares ` +
        `(the container would run a split react graph):\n${offenders.join("\n")}\n` +
        `Check the build's shared configuration — every UI_SHARED_DEPS entry must stay a shared module ` +
        `with import:false in the consumer role, never a bundled import.`,
    );
  }
}

export function assertExternalizedNamesResolve(input: {
  distRoot: string;
  cwd: string;
  prefixes: readonly string[];
}): void {
  const specifiers = new Map<string, Set<string>>();
  for (const file of collectJsFiles(input.distRoot)) {
    const content = readFileSync(file, "utf8");
    for (const pattern of SPECIFIER_PATTERNS) {
      for (const match of content.matchAll(pattern)) {
        const specifier = match[1] ?? "";
        if (
          !input.prefixes.some((prefix) => specifier === prefix || specifier.startsWith(prefix))
        ) {
          continue;
        }
        const files = specifiers.get(specifier) ?? new Set<string>();
        files.add(file.slice(input.distRoot.length + 1));
        specifiers.set(specifier, files);
      }
    }
  }
  if (specifiers.size === 0) return;

  const require = createRequire(join(input.cwd, "__ssr_probe_base__.js"));
  const failures: string[] = [];
  for (const [specifier, files] of specifiers) {
    try {
      require.resolve(specifier);
    } catch (cause) {
      failures.push(
        `  ${specifier}\n    referenced by:\n${[...files]
          .map((file) => `      ${file}`)
          .join("\n")}\n    (${describeCause(cause)})`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `[ssr-probe] externalized names in the SSR bundle do not resolve from the building workspace — ` +
        `the runtime require would fail at container load:\n${failures.join("\n")}`,
    );
  }
}
