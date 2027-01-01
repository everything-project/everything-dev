import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HOST_PROVIDED_DEPS } from "every-plugin/remote-runtime";
import { CORE_SHARED_DEPS, UI_SHARED_DEPS } from "every-plugin/shared-deps-spec";
import { describe, expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";

// #933: the host image is built from the parent lockfile, whose
// @module-federation/* resolutions are what the smoke composition (`bos check --leg composition`) gate
// compares every plugin bundle against (pluginVersion must equal the host's
// exactly). A caret catalog row makes every child that re-resolves its
// lockfile float to the newest patch — its bundles then report a newer
// pluginVersion than the image and the deploy smoke fails with "redeploy
// this plugin", which can never succeed. These rows must stay exact so
// children resolve the same versions the image was built from. Exactness is
// also the gate's own requirement: the truth gate and mf-compat checks
// compare versions for equality, not range satisfaction.

const MF_PREFIX = "@module-federation/";

const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function loadWorkspaceCatalog(): Record<string, string> {
  const workspace = parse(
    readFileSync(join(import.meta.dirname, "../../../../pnpm-workspace.yaml"), "utf8"),
  ) as { catalog?: Record<string, string> };
  return workspace.catalog ?? {};
}

interface LockfileCatalogRow {
  specifier?: string;
  version?: string;
}

function loadLockfileCatalogRows(): Record<string, LockfileCatalogRow> {
  const raw = readFileSync(join(import.meta.dirname, "../../../../pnpm-lock.yaml"), "utf8");
  const documents = parseAllDocuments<Record<string, unknown>>(raw, { strict: false })
    .map((document) => document.toJS() as Record<string, unknown> | null)
    .filter((document): document is Record<string, unknown> => document !== null);
  const lockfile = documents.find((document) => "catalogs" in document);
  const catalogs = (lockfile?.catalogs ?? {}) as Record<string, Record<string, LockfileCatalogRow>>;
  return catalogs.default ?? {};
}

function mfCatalogRows(catalog: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(catalog).filter(([name]) => name.startsWith(MF_PREFIX)));
}

function workspaceOverrides(): Record<string, string> {
  const workspace = parse(
    readFileSync(join(import.meta.dirname, "../../../../pnpm-workspace.yaml"), "utf8"),
  ) as { overrides?: Record<string, string> };
  return workspace.overrides ?? {};
}

describe("MF catalog pins", () => {
  it("pins every @module-federation/* row to an exact version", () => {
    const rows = mfCatalogRows(loadWorkspaceCatalog());
    expect(
      Object.keys(rows).length,
      "the catalog must ship @module-federation/* rows",
    ).toBeGreaterThan(0);
    const floating = Object.entries(rows)
      .filter(([, version]) => !EXACT_VERSION_RE.test(version))
      .map(([name, version]) => `  "${name}": "${version}",`);
    expect(
      floating,
      [
        "@module-federation/* catalog rows must be exact (no ^, ~, or range) —",
        "children inherit these rows verbatim and the host image's mf-compat",
        "gate requires pluginVersion equality, so a floating row re-resolves",
        "children past the image and fails every deploy smoke (#933).",
        "Bump these rows deliberately, together with pnpm-lock.yaml:",
        floating.join("\n"),
      ].join("\n"),
    ).toEqual([]);
  });

  it("matches the lockfile's recorded catalog specifiers and resolutions", () => {
    const catalog = mfCatalogRows(loadWorkspaceCatalog());
    const lockfileRows = loadLockfileCatalogRows();
    const stale = Object.entries(catalog)
      .filter(([name]) => name in lockfileRows)
      .flatMap(([name, version]) => {
        const row = lockfileRows[name]!;
        if (row.specifier !== version || row.version !== version) {
          return [
            `  "${name}": catalog=${version}, lockfile specifier=${row.specifier}, resolved=${row.version}`,
          ];
        }
        return [];
      });
    expect(
      stale,
      [
        "pnpm-lock.yaml's catalogs.default disagrees with pnpm-workspace.yaml —",
        "run `pnpm install --lockfile-only` after changing catalog rows, or CI's",
        "--frozen-lockfile install fails:",
        stale.join("\n"),
      ].join("\n"),
    ).toEqual([]);
  });
});

describe("shared-dep catalog derivation (plan 124, C3 — the catalog is the build-time declaration)", () => {
  it("pins every npm-resolved shared-dep spec to an exact catalog row", () => {
    const catalog = loadWorkspaceCatalog();
    const specs = [...CORE_SHARED_DEPS, ...UI_SHARED_DEPS].filter(
      (spec) => spec.resolution === "package",
    );
    expect(specs.length).toBeGreaterThan(0);
    const drifting = specs.flatMap((spec) => {
      const row = catalog[spec.name];
      if (row === undefined) return [`  "${spec.name}": no catalog row`];
      if (!EXACT_VERSION_RE.test(row)) return [`  "${spec.name}": "${row}" (floating)`];
      return [];
    });
    expect(
      drifting,
      [
        "Shared-dep specs resolve their versions from the installed graph at build",
        "time; under nodeLinker: hoisted the catalog row IS the version every",
        "workspace gets. A floating row re-resolves children past the host image",
        "and fails every deploy smoke (#933's class):",
        drifting.join("\n"),
      ].join("\n"),
    ).toEqual([]);
  });

  it("declares every subpath share's package in the catalog (presence — the release pin owns exactness)", () => {
    const catalog = loadWorkspaceCatalog();
    const subpaths = UI_SHARED_DEPS.filter((spec) => spec.resolution === "subpath");
    expect(subpaths.map((spec) => spec.name)).toEqual([
      "everything-dev/ui/auth",
      "everything-dev/ui/i18n",
    ]);
    for (const spec of subpaths) {
      const pkg = spec.name.split("/")[0]!;
      expect(
        catalog[pkg],
        `${pkg} (package of "${spec.name}") must have a catalog row`,
      ).toBeDefined();
    }
  });

  it("every overrides row references an existing catalog row — the hand-maintained duplicates cannot drift", () => {
    const catalog = loadWorkspaceCatalog();
    const overrides = workspaceOverrides();
    expect(Object.keys(overrides).length).toBeGreaterThan(0);
    const dangling = Object.entries(overrides)
      .filter(([, target]) => target === "catalog:")
      .filter(([name]) => catalog[name] === undefined)
      .map(([name]) => `  "${name}": overrides "catalog:" but the catalog has no such row`);
    expect(
      dangling,
      ["Every overrides entry mirrors a catalog row:", dangling.join("\n")].join("\n"),
    ).toEqual([]);
  });
});

describe("HOST_PROVIDED_DEPS contract derivation (plan 124, C3 — three scopes from the spec)", () => {
  it("derives core verbatim from CORE_SHARED_DEPS", () => {
    expect(HOST_PROVIDED_DEPS.core).toBe(CORE_SHARED_DEPS);
  });

  it("derives ui from the critical package-resolution specs, exclusions named", () => {
    expect(HOST_PROVIDED_DEPS.ui.map((spec) => spec.name).sort()).toEqual([
      "@lingui/core",
      "@lingui/react",
      "@orpc/client",
      "@orpc/contract",
      "@tanstack/react-query",
      "@tanstack/react-router",
      "react",
      "react-dom",
    ]);
    expect(UI_SHARED_DEPS.find((spec) => spec.name === "sonner")?.critical).toBe(false);
    expect(
      UI_SHARED_DEPS.filter((spec) => spec.resolution === "subpath").map((spec) => spec.name),
    ).toEqual(["everything-dev/ui/auth", "everything-dev/ui/i18n"]);
    for (const excluded of ["sonner", "everything-dev/ui/auth", "everything-dev/ui/i18n"]) {
      expect(
        HOST_PROVIDED_DEPS.ui.map((spec) => spec.name),
        `${excluded} is excluded from the provisioned ui scope`,
      ).not.toContain(excluded);
    }
  });

  it("process externals stay out of the share scopes — the require cache is their singleton mechanism", () => {
    expect([...HOST_PROVIDED_DEPS.process]).toEqual(["everything-dev/db"]);
    const sharedNames = [...CORE_SHARED_DEPS, ...UI_SHARED_DEPS].map((spec) => spec.name);
    for (const name of HOST_PROVIDED_DEPS.process) {
      expect(sharedNames, `${name} must not be a share`).not.toContain(name);
    }
  });
});
