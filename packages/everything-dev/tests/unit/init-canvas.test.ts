import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildChildLlmsTxt } from "../../src/services/scaffold/child-agent-surfaces";
import {
  buildCanvasIndexRoute,
  buildChildAgentsMd,
  buildKeepOrCutDoc,
  buildNeutralAppSidebar,
  buildNeutralAppsGrid,
  buildNeutralNextSteps,
  buildNeutralPublicHeader,
  buildNeutralPublicShell,
  buildStarterRouteExclusions,
  generateStarterCanvas,
  STARTER_PRODUCT_EXCLUSIONS,
} from "../../src/services/scaffold/init";

const dirs: string[] = [];

function scratch(): string {
  const dir = join(tmpdir(), `init-canvas-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("blank-canvas exclusions (#1659)", () => {
  it("excludes the parent's product routes at every level", () => {
    for (const route of [
      "ui/src/routes/_public/index.tsx",
      "ui/src/routes/_public/about.tsx",
      "ui/src/routes/_public/connect.tsx",
      "ui/src/routes/_public/customize.tsx",
      "ui/src/routes/_public/skill.tsx",
      "ui/src/routes/_public/start.tsx",
    ]) {
      expect(buildStarterRouteExclusions("simple", {})).toContain(route);
      expect(buildStarterRouteExclusions("advanced", {})).toContain(route);
    }
    for (const entry of [
      "_public/index.tsx",
      "_public/about.tsx",
      "_public/connect.tsx",
      "_public/customize.tsx",
      "_public/skill.tsx",
      "_public/start.tsx",
    ]) {
      expect(STARTER_PRODUCT_EXCLUSIONS).toContain(entry);
    }
  });

  it("a parent reclaim (levels[level].include) removes a route from the exclusions", () => {
    const parentConfig = {
      starter: { levels: { advanced: { include: ["_public/index.tsx"] } } },
    };
    const exclusions = buildStarterRouteExclusions("advanced", parentConfig);
    expect(exclusions).not.toContain("ui/src/routes/_public/index.tsx");
    expect(exclusions).toContain("ui/src/routes/_public/about.tsx");
  });
});

describe("generateStarterCanvas", () => {
  it("generates the canvas index, neutral chrome, and the keep-or-cut doc", () => {
    const dir = scratch();
    const excluded = new Set([
      "ui/src/routes/_public/index.tsx",
      "ui/src/routes/_public/about.tsx",
      "ui/src/routes/_public/connect.tsx",
      "ui/src/routes/_public/customize.tsx",
      "ui/src/routes/_public/skill.tsx",
    ]);
    const generated = generateStarterCanvas(dir, excluded, "my-app");

    expect(generated).toContain("ui/src/routes/_public/index.tsx");
    expect(generated).toContain("ui/src/components/layout/public-header.tsx");
    expect(generated).toContain("ui/src/components/layout/public-shell.tsx");
    expect(generated).toContain("KEEP-OR-CUT.md");

    const index = readFileSync(join(dir, "ui/src/routes/_public/index.tsx"), "utf-8");
    expect(index).toContain('createFileRoute("/_public/")');
    expect(index).toContain("getAppName()");
    expect(index).toContain("/skill.md");
    expect(index).not.toContain("The open runtime for composable apps");
    expect(index).not.toContain("Compose apps over");
    expect(index).toContain("Check the API");
    expect(index).toContain('data-testid="canvas.ping"');
    expect(index).toContain("</section>");
    expect(index).not.toContain("PublicShell");
    expect(index.trimEnd().endsWith("}")).toBe(true);

    const header = readFileSync(join(dir, "ui/src/components/layout/public-header.tsx"), "utf-8");
    expect(header).not.toContain("/about");
    expect(header).not.toContain("/docs");
    expect(header).not.toContain("/skill");

    const shell = readFileSync(join(dir, "ui/src/components/layout/public-shell.tsx"), "utf-8");
    expect(shell).toContain("PublicShell");
    expect(shell).toContain("PublicShellFooter");
    expect(shell).not.toContain('to="/about"');

    const doc = readFileSync(join(dir, "KEEP-OR-CUT.md"), "utf-8");
    expect(doc).toContain("my-app");
    expect(doc).toContain("starter.levels[level].include");
  });

  it("never overwrites an existing canvas index", () => {
    const dir = scratch();
    const routesDir = join(dir, "ui/src/routes/_public");
    mkdirSync(routesDir, { recursive: true });
    writeFileSync(join(routesDir, "index.tsx"), "// mine\n");
    generateStarterCanvas(dir, new Set(["ui/src/routes/_public/index.tsx"]), "my-app");
    expect(readFileSync(join(routesDir, "index.tsx"), "utf-8")).toBe("// mine\n");
  });

  it("the neutral chrome declares no dead props or imports (#1717)", () => {
    const header = buildNeutralPublicHeader();
    expect(header).not.toContain("focused");
    expect(header).toContain("Link");
    const shell = buildNeutralPublicShell();
    expect(shell).not.toContain("focused");
    expect(shell).not.toContain('@tanstack/react-router"');
  });

  it("a simple starter (auth area excluded) gets the signed-in menu without parent product links (#1717)", () => {
    const dir = scratch();
    const excluded = new Set([
      "ui/src/routes/_public/index.tsx",
      "ui/src/routes/_authenticated.tsx",
      "ui/src/routes/_authenticated/**",
    ]);
    const generated = generateStarterCanvas(dir, excluded, "my-app");
    expect(generated).toContain("ui/src/components/layout/user-nav-menu.tsx");

    const menu = readFileSync(join(dir, "ui/src/components/layout/user-nav-menu.tsx"), "utf-8");
    expect(menu).not.toContain('to="/dashboard"');
    expect(menu).not.toContain('to="/settings"');
    expect(menu).not.toContain("GearIcon");
    expect(menu).not.toContain("HouseIcon");
    expect(menu).not.toContain("@tanstack/react-router");
    expect(menu).toContain("account.signout-menuitem");
    expect(menu).toContain("UserNavMenuContent");
  });

  it("an advanced starter (auth area kept) keeps the template menu", () => {
    const dir = scratch();
    const generated = generateStarterCanvas(
      dir,
      new Set(["ui/src/routes/_public/index.tsx"]),
      "my-app",
    );
    expect(generated).not.toContain("ui/src/components/layout/user-nav-menu.tsx");
    expect(existsSync(join(dir, "ui/src/components/layout/user-nav-menu.tsx"))).toBe(false);
  });

  it("the keep-or-cut doc carries the branding checklist (#1722)", () => {
    const doc = buildKeepOrCutDoc("my-app");
    expect(doc).toContain("## Branding");
    expect(doc).toContain("favicon.ico");
    expect(doc).toContain("metadata.png");
    expect(doc).toContain("site.webmanifest");
  });

  it("a reclaimed index skips canvas generation for that route", () => {
    const dir = scratch();
    const generated = generateStarterCanvas(
      dir,
      new Set(["ui/src/routes/_public/about.tsx"]),
      "my-app",
    );
    expect(generated).not.toContain("ui/src/routes/_public/index.tsx");
    expect(existsSync(join(dir, "ui/src/routes/_public/index.tsx"))).toBe(false);
    expect(generated).toContain("ui/src/components/layout/public-header.tsx");
  });

  it("nothing is generated when nothing is excluded", () => {
    const dir = scratch();
    expect(generateStarterCanvas(dir, new Set(), "my-app")).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("the canvas route references no parent branding and the doc lists the checks", () => {
    expect(buildCanvasIndexRoute()).not.toMatch(/everything\.dev(?=\.dev| project)/);
    expect(buildKeepOrCutDoc("x")).toContain("born-healthy");
    expect(buildNeutralPublicHeader()).toContain('data-testid="public-header"');
    expect(buildNeutralPublicShell()).toContain('data-testid="public-shell"');
  });

  it("the canvas home is content-only — the _public mount layout provides the shell (#1814)", () => {
    const index = buildCanvasIndexRoute();
    expect(index).not.toContain("PublicShell");
    expect(index).not.toContain("public-shell");
    expect(index).toContain('createFileRoute("/_public/")');
  });

  it("an advanced starter gets the neutral dashboard pieces for the excluded parent surfaces (#1757)", () => {
    const dir = scratch();
    const excluded = new Set([
      "ui/src/routes/_public/index.tsx",
      "ui/src/routes/_authenticated/_dashboard/things/**",
      "ui/src/routes/_authenticated/_dashboard/deploys.tsx",
    ]);
    const generated = generateStarterCanvas(dir, excluded, "my-app");
    expect(generated).toContain("ui/src/components/layout/app-sidebar.tsx");
    expect(generated).toContain("ui/src/routes/_authenticated/_dashboard/dashboard/-next-steps.ts");
    expect(generated).toContain(
      "ui/src/routes/_authenticated/_dashboard/dashboard/-next-steps.test.ts",
    );
    expect(generated).toContain("ui/src/routes/_authenticated/_dashboard/dashboard/-apps-grid.tsx");
    expect(generated).toContain(
      "ui/src/routes/_authenticated/_dashboard/dashboard/-apps-grid.test.tsx",
    );

    const sidebar = readFileSync(join(dir, "ui/src/components/layout/app-sidebar.tsx"), "utf-8");
    expect(sidebar).not.toContain('to="/about"');
    expect(sidebar).not.toContain('to="/docs"');
    expect(sidebar).toContain('to="/settings"');
    expect(sidebar).toContain("SidebarOrgSwitcher");

    const steps = readFileSync(
      join(dir, "ui/src/routes/_authenticated/_dashboard/dashboard/-next-steps.ts"),
      "utf-8",
    );
    expect(steps).not.toContain("open-things");
    expect(steps).not.toContain('"/things"');
    expect(steps).toContain('id: "open-home"');
    expect(steps).toContain('to: "/"');

    const grid = readFileSync(
      join(dir, "ui/src/routes/_authenticated/_dashboard/dashboard/-apps-grid.tsx"),
      "utf-8",
    );
    expect(grid).toContain("export function AppsGrid");
    expect(grid).not.toContain("deploys-queries");
    expect(grid).not.toContain("queries/registry");
    expect(grid).not.toContain('to="/dashboard/deploys"');
    expect(grid).not.toContain('to="/start"');
  });

  it("no dashboard canvas when the auth area is excluded (simple) or the surface stays included", () => {
    const dir = scratch();
    const simpleExcluded = new Set([
      "ui/src/routes/_authenticated.tsx",
      "ui/src/routes/_authenticated/**",
      "ui/src/routes/_authenticated/_dashboard/things/**",
      "ui/src/routes/_authenticated/_dashboard/deploys.tsx",
    ]);
    expect(
      generateStarterCanvas(dir, simpleExcluded, "my-app").filter((entry) =>
        entry.includes("dashboard/"),
      ),
    ).toEqual([]);

    const remoteApiExcluded = new Set(["ui/src/routes/_authenticated/_dashboard/things/**"]);
    const generated = generateStarterCanvas(dir, remoteApiExcluded, "my-app");
    expect(generated).toContain("ui/src/routes/_authenticated/_dashboard/dashboard/-next-steps.ts");
    expect(generated).not.toContain(
      "ui/src/routes/_authenticated/_dashboard/dashboard/-apps-grid.tsx",
    );
  });

  it("the neutral next-steps data carries to and icon so the copied list compiles unchanged", () => {
    const steps = buildNeutralNextSteps();
    expect(steps).toContain("to: NextStepTo");
    expect(steps).toContain("icon: Icon");
    expect(steps).toMatch(/export type NextStepTo =/);
    expect(steps).not.toContain("/things");
    expect(steps).not.toContain("/docs");
    expect(buildNeutralAppsGrid()).not.toContain("@tanstack/react-router");
    expect(buildNeutralAppSidebar()).not.toContain("/about");
  });
});

describe("child prompt budgets (#1659, research F1/F3)", () => {
  it("the generated AGENTS.md stays within 200 lines", () => {
    const skillsBlock = Array.from(
      { length: 20 },
      (_, i) =>
        `- skill-${i}: a workflow skill with a description line that agents load on demand.`,
    ).join("\n");
    const lines = buildChildAgentsMd(skillsBlock).split("\n");
    expect(lines.length).toBeLessThanOrEqual(200);
  });
});

describe("child llms.txt byte sizes (#1659, research F9/F10)", () => {
  it("the skill.md link carries its byte size when known", () => {
    const text = buildChildLlmsTxt("my-app", { skillMdBytes: 9728 });
    expect(text).toMatch(/\[Skill\]\(\/skill\.md\) \(~10 kB\)/);
  });

  it("omits the size when unknown", () => {
    expect(buildChildLlmsTxt("my-app")).toMatch(/\[Skill\]\(\/skill\.md\):/);
  });
});
