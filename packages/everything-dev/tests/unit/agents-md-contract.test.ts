import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { frameworkRepoUrl } from "../../src/services/framework-home";
import {
  childSurfaceTitle,
  driftedChildAgentSurfaces,
  expectedChildLlmsTxt,
  expectedChildSkillMd,
  personalizeAgentSurfaces,
  repairChildAgentSurfaces,
} from "../../src/services/scaffold/child-agent-surfaces";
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

describe("child llms.txt/skill.md contract", () => {
  const APP = {
    title: "my app",
    account: "me.near",
    repository: "https://github.com/me/my-app",
  };

  it("init surface generation writes exactly what sync expects — one builder, no drift (#1490)", () => {
    const projectDir = tempDir();
    personalizeAgentSurfaces(projectDir, APP);

    const skillMdPath = join(projectDir, "ui", "public", "skill.md");
    expect(readFileSync(skillMdPath, "utf-8")).toBe(expectedChildSkillMd(APP));
    expect(readFileSync(join(projectDir, "ui", "public", "llms.txt"), "utf-8")).toBe(
      expectedChildLlmsTxt(APP, statSync(skillMdPath).size),
    );
  });

  it("the account fallback and the repository-less repoLink agree across init and sync", () => {
    const projectDir = tempDir();
    personalizeAgentSurfaces(projectDir, { account: APP.account });

    const skillMd = readFileSync(join(projectDir, "ui", "public", "skill.md"), "utf-8");
    expect(skillMd).toBe(expectedChildSkillMd({ account: APP.account }));
    expect(skillMd).toContain(APP.account);
    expect(childSurfaceTitle({})).toBe("app");
  });

  it("the framework repo URL never survives regeneration — init and sync sanitize alike", () => {
    const projectDir = tempDir();
    personalizeAgentSurfaces(projectDir, { title: APP.title, repository: frameworkRepoUrl() });

    const skillMd = readFileSync(join(projectDir, "ui", "public", "skill.md"), "utf-8");
    expect(skillMd).not.toContain(frameworkRepoUrl());
    expect(skillMd).toBe(
      expectedChildSkillMd({ title: APP.title, repository: frameworkRepoUrl() }),
    );
  });

  it("a surface pointing at the framework repo is drifted; a missing or child-local one is not (#1490)", () => {
    const projectDir = tempDir();
    mkdirSync(join(projectDir, "ui", "public"), { recursive: true });
    writeFileSync(
      join(projectDir, "ui", "public", "skill.md"),
      `- [Repository](${frameworkRepoUrl()}): Clone and read \`AGENTS.md\` for full development instructions.\n`,
    );
    writeFileSync(join(projectDir, "ui", "public", "llms.txt"), "# child-local\n");

    expect(driftedChildAgentSurfaces(projectDir)).toEqual(["ui/public/skill.md"]);
  });

  it("a partial regeneration embeds the sibling's real byte size and leaves the child-local sibling untouched (#1490)", () => {
    const projectDir = tempDir();
    mkdirSync(join(projectDir, "ui", "public"), { recursive: true });
    const childLocalSkillMd = "# hand-tuned skill doc\n\nwith extra paragraphs of its own\n";
    writeFileSync(join(projectDir, "ui", "public", "skill.md"), childLocalSkillMd);
    writeFileSync(
      join(projectDir, "ui", "public", "llms.txt"),
      `## Source\n\n- [Repository](${frameworkRepoUrl()}): clone and read AGENTS.md.\n`,
    );

    expect(repairChildAgentSurfaces(projectDir, APP)).toEqual(["ui/public/llms.txt"]);
    expect(readFileSync(join(projectDir, "ui", "public", "skill.md"), "utf-8")).toBe(
      childLocalSkillMd,
    );
    expect(readFileSync(join(projectDir, "ui", "public", "llms.txt"), "utf-8")).toBe(
      expectedChildLlmsTxt(APP, Buffer.byteLength(childLocalSkillMd)),
    );
  });
});
