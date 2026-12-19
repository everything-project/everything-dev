import { describe, expect, it } from "vitest";
import { bosContract } from "../../src/contract";
import { buildChildSkillMd } from "../../src/services/scaffold/child-agent-surfaces";
import { buildChildAgentsMd, buildChildRootScripts } from "../../src/services/scaffold/init";

const agentsMd = buildChildAgentsMd("");
const skillMd = buildChildSkillMd("test app", "https://github.com/test/repo");

const camelToKebab = (name: string): string =>
  name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

const cliCommandNames = new Set([
  ...Object.keys(bosContract),
  ...Object.keys(bosContract).map(camelToKebab),
]);

function quickCommandsBlock(markdown: string): string[] {
  const sectionStart = markdown.indexOf("## Quick commands");
  expect(sectionStart, "the generated AGENTS.md carries Quick commands").toBeGreaterThanOrEqual(0);
  const fence = markdown.indexOf("```bash", sectionStart);
  const end = markdown.indexOf("```", fence + 7);
  return markdown
    .slice(fence + 7, end)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

describe("the generated child AGENTS.md quick commands resolve (drift guard)", () => {
  const block = quickCommandsBlock(agentsMd);
  const scripts = buildChildRootScripts({ ui: true, api: true, host: true, plugins: true });

  it("the block is non-empty and every token is real", () => {
    expect(block.length).toBeGreaterThan(0);
    for (const line of block) {
      const pnpmRun = /^pnpm run ([a-z:.-]+)/.exec(line);
      if (pnpmRun) {
        expect(
          scripts[pnpmRun[1]],
          `"${line}" names a script the generated child package.json must have`,
        ).toBeDefined();
        continue;
      }
      const bos = /^bos ([a-z-]+(?: [a-z-]+)?)/.exec(line);
      if (bos) {
        expect(
          cliCommandNames.has(bos[1]),
          `"${line}" names a command the bos CLI registry must have`,
        ).toBe(true);
      }
    }
  });

  it("the first quick command exists — the fresh-clone bootstrap", () => {
    const first = block[0] ?? "";
    expect(first.startsWith("bos install")).toBe(true);
  });
});

describe("no shipped brief teaches a retired command", () => {
  const retiredCommands = [
    { command: "bos sync", reason: '"bos sync" is retired (#541)' },
    {
      command: "bos publish --deploy",
      reason:
        '"bos publish --deploy" is retired (#1735) — bos publish is config-only, bos deploy runs the full train',
    },
    {
      command: "bos build --deploy",
      reason: '"bos build --deploy" is retired (#1735) — bos deploy runs the full train',
    },
  ];

  const collectSkillSurfaces = async (): Promise<string[]> => {
    const { existsSync, readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const repoRoot = join(import.meta.dirname, "..", "..", "..", "..");
    const surfaces: string[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 6) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name === "dist") continue;
          walk(full, depth + 1);
        } else if (entry.name === "SKILL.md" || entry.name.endsWith(".md")) {
          surfaces.push(full);
        }
      }
    };
    const packageSkillTrees = readdirSync(join(repoRoot, "packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join("packages", entry.name, "skills"))
      .filter((dir) => existsSync(join(repoRoot, dir)));
    for (const dir of [".agents/skills", ...packageSkillTrees]) {
      walk(join(repoRoot, dir), 0);
    }
    expect(surfaces.length).toBeGreaterThan(0);
    return surfaces;
  };

  it.each(
    retiredCommands.map((r) => [r.command, r.reason] as const),
  )("%s appears in no skill, template, or generated brief", async (command, reason) => {
    const { readFileSync } = await import("node:fs");
    const surfaces = await collectSkillSurfaces();
    const offenders = surfaces.filter((path) => readFileSync(path, "utf8").includes(command));
    expect(offenders, `${reason} — taught in: ${offenders.join(", ")}`).toEqual([]);
  });

  it("the generated briefs carry no retired command", () => {
    for (const { command } of retiredCommands) {
      expect(agentsMd.includes(command)).toBe(false);
      expect(skillMd.includes(command)).toBe(false);
    }
  });
});

describe("the generated child skill.md tells the process truth", () => {
  it("the intent-load line uses the # form with one runner spelling", () => {
    const match = /`pnpm dlx @tanstack\/intent@latest load ([^`]+)`/.exec(skillMd);
    expect(match, "the skill.md carries a pnpm dlx intent-load line").toBeTruthy();
    expect(match?.[1]).toContain("everything-dev#");
  });

  it("the architecture note names the child processes, not one shared host", () => {
    expect(skillMd).toContain("each unit runs in its own child process");
    expect(skillMd).not.toContain("Everything runs in the same host process");
  });
});
