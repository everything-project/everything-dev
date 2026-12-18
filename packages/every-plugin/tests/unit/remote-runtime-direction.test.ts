import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SEAM_DIR = resolve(import.meta.dirname, "../../src/remote-runtime");

const seamFiles = (): string[] => {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith(".ts")) out.push(full);
    }
  };
  walk(SEAM_DIR);
  return out;
};

const staticImportsOf = (source: string): string[] => {
  const specifiers: string[] = [];
  const patterns = [
    /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g,
    /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      specifiers.push(match[1] ?? "");
    }
  }
  return specifiers;
};

const dynamicImportsOf = (source: string): Array<{ literal: string | null; raw: string }> => {
  const out: Array<{ literal: string | null; raw: string }> = [];
  for (const match of source.matchAll(/import\(\s*(['"])([^'"]+)\1\s*\)/g)) {
    out.push({ literal: match[2] ?? null, raw: match[0] ?? "" });
  }
  for (const match of source.matchAll(/import\(\s*([^'")][^)]*)\)/g)) {
    out.push({ literal: null, raw: match[0] ?? "" });
  }
  return out;
};

const BARE_ALLOWLIST: RegExp[] = [/^effect($|\/)/, /^@module-federation\//, /^node:/];
const SIBLING_ALLOWLIST = new Set([
  "../integrity",
  "../shared-deps-spec",
  "../ui/manifest/contract",
  "../ui/manifest/index",
  "../build/artifact-names",
]);

describe("the remote-runtime seam's dependency direction (plan 124)", () => {
  it("imports only effect, the MF family, node builtins, and the enumerated every-remote siblings", () => {
    for (const file of seamFiles()) {
      const source = readFileSync(file, "utf8");
      for (const specifier of staticImportsOf(source)) {
        if (specifier.startsWith(".")) {
          const resolvedBase = resolve(dirname(file), specifier);
          const inSeam = resolvedBase.startsWith(SEAM_DIR);
          if (!inSeam) {
            expect(
              SIBLING_ALLOWLIST.has(specifier),
              `${file} imports "${specifier}" — not in the every-remote sibling allowlist`,
            ).toBe(true);
          }
        } else {
          expect(
            BARE_ALLOWLIST.some((rx) => rx.test(specifier)),
            `${file} imports "${specifier}" — bare imports must be effect, @module-federation/*, or node:*`,
          ).toBe(true);
        }
      }
    }
  });

  it("never uses a non-literal dynamic import, and every literal one is a seam module", () => {
    for (const file of seamFiles()) {
      const source = readFileSync(file, "utf8");
      for (const dynamic of dynamicImportsOf(source)) {
        expect(
          dynamic.literal,
          `${file} has a non-literal dynamic import: ${dynamic.raw} — loader tables live with the provider, never in the seam`,
        ).not.toBeNull();
        const resolvedBase = resolve(dirname(file), dynamic.literal ?? "");
        expect(
          resolvedBase.startsWith(SEAM_DIR),
          `${file} dynamically imports "${dynamic.literal}" outside the seam`,
        ).toBe(true);
      }
    }
  });

  it("never touches MF's global instance registry", () => {
    for (const file of seamFiles()) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toMatch(/getInstance\(/);
      expect(source).not.toMatch(/setGlobalFederationInstance\(/);
    }
  });

  it("MF's global registry is claimed by exactly one file platform-wide — the boot-plane owner", () => {
    const platformSrcRoots = [
      resolve(import.meta.dirname, "../../src"),
      resolve(import.meta.dirname, "../../../everything-dev/src"),
      resolve(import.meta.dirname, "../../../host/src"),
    ];
    const claimants: string[] = [];
    const scan = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          scan(full);
        } else if (entry.endsWith(".ts")) {
          const source = readFileSync(full, "utf8");
          if (/setGlobalFederationInstance\(/.test(source) || /getInstance\(\)/.test(source)) {
            claimants.push(full);
          }
        }
      }
    };
    for (const root of platformSrcRoots) {
      if (!statSync(root, { throwIfNoEntry: false })) continue;
      scan(root);
    }
    expect(
      claimants,
      `MF's global registry must be claimed by exactly one file, found: ${claimants.join(", ")}`,
    ).toHaveLength(1);
  });

  it("derives the contract from the spec — no hand-listed shared names", () => {
    const contract = readFileSync(join(SEAM_DIR, "shared-contract.ts"), "utf8");
    expect(contract).toContain("CORE_SHARED_DEPS");
    expect(contract).toContain("UI_SHARED_DEPS.filter");
    expect(contract).not.toMatch(/"(react|react-dom|effect|zod|every-plugin)"/);
    expect(contract).not.toMatch(/"@orpc\/[a-z-]+"/);
    expect(contract).not.toMatch(/"@tanstack\/[a-z-]+"/);
    expect(contract).not.toMatch(/"@lingui\/[a-z-]+"/);
    expect(seamFiles().length).toBeGreaterThan(0);
  });
});
