import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildChildAgentsMd,
  extractSkillsBlock,
  personalizeAgentsMd,
} from "../../src/services/scaffold/init";
import { expectedChildAgentsMd } from "../../src/services/scaffold/sync";

const SKILLS_BLOCK = "<!-- intent-skills:start -->\nblock\n<!-- intent-skills:end -->";
const SOURCE_MD = `> routing header\n\n${SKILLS_BLOCK}\n\n# Parent\n`;

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agents-md-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("child AGENTS.md contract", () => {
  it("init personalization writes exactly what sync expects — one builder, no drift", async () => {
    const sourceDir = tempDir();
    writeFileSync(join(sourceDir, "AGENTS.md"), SOURCE_MD);
    const projectDir = tempDir();
    writeFileSync(join(projectDir, "AGENTS.md"), SOURCE_MD);

    await personalizeAgentsMd(projectDir);

    const expected = expectedChildAgentsMd(sourceDir);
    expect(expected).not.toBeNull();
    const written = readFileSync(join(projectDir, "AGENTS.md"), "utf-8");
    expect(written).toBe(expected!.content);
    expect(written.startsWith(SKILLS_BLOCK)).toBe(true);
    expect(written).not.toContain("# Parent");
  });

  it("the contract stays within 150 lines and carries the load-bearing invariants", () => {
    const md = buildChildAgentsMd(SKILLS_BLOCK);
    const instructions = md.slice(md.indexOf(SKILLS_BLOCK) + SKILLS_BLOCK.length);
    expect(instructions.split("\n").length).toBeLessThanOrEqual(150);
    for (const marker of [
      "*.gen.*",
      "FRAMEWORK-OWNED",
      "bos.lock.json",
      ".agents/skills/",
      "/everything-dev-app",
      "bos deploy",
    ]) {
      expect(md).toContain(marker);
    }
  });

  it("the contract leaves the deploy recipes to the publish-sync skill", () => {
    const md = buildChildAgentsMd(SKILLS_BLOCK);
    expect(md).toContain("everything-dev#publish-sync");
    expect(md).not.toContain("railway.com");
    expect(md).not.toContain("near-cli-rs");
    expect(md).not.toContain("BETTER_AUTH_SECRET");
  });

  it("extractSkillsBlock passes the managed block through untouched", () => {
    expect(extractSkillsBlock(SOURCE_MD)).toBe(SKILLS_BLOCK);
    expect(extractSkillsBlock("# no block\n")).toBe("");
  });
});
