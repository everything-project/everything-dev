import { describe, expect, it } from "vitest";
import { CLI_LOOP_KEYS, cliReferenceModel, renderCliReference } from "../../src/cli/reference";
import { bosEnvRegistry, renderEnvReference } from "../../src/services/env-registry";

describe("cliReferenceModel", () => {
  const model = cliReferenceModel();

  it("covers every loop key", () => {
    for (const key of CLI_LOOP_KEYS) {
      expect(model.find((entry) => entry.key === key)).toBeDefined();
    }
  });

  it("keeps loop entries ordered spawn → discover → compose → run → gate → ship", () => {
    const rendered = renderCliReference();
    const tableStart = rendered.indexOf("| `bos ");
    const tableEnd = rendered.indexOf("## Advanced");
    const table = rendered.slice(tableStart, tableEnd);
    const positions = CLI_LOOP_KEYS.map((key) => {
      const entry = model.find((candidate) => candidate.key === key)!;
      return table.indexOf(`| \`bos ${entry.path.join(" ")}`);
    });
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("derives every command path from the meta, not from camel case alone", () => {
    const pluginAdd = model.find((entry) => entry.key === "pluginAdd")!;
    expect(pluginAdd.path).toEqual(["plugin", "add"]);
  });

  it("renders flags with types and defaults from the option schemas", () => {
    const rendered = renderCliReference();
    expect(rendered).toContain("| `--force` | `boolean` |");
    expect(rendered).toContain('"all"');
  });

  it("renders the contract's description and examples as the deep dive", () => {
    const rendered = renderCliReference();
    const deployIndex = rendered.indexOf("## The loop, in depth");
    const nextIndex = rendered.indexOf("## Advanced");
    const section = rendered.slice(deployIndex, nextIndex);
    expect(section).toContain("**self-deploy**");
    expect(section).toContain("```bash");
    expect(section).toContain("bos deploy --packages local");
  });

  it("keeps the skill's loop-in-depth fed by the same contract fields", () => {
    const rendered = renderCliReference({ sections: "loop" });
    expect(rendered).toContain("## The loop, in depth");
    expect(rendered).toContain("CSR shell");
    expect(rendered).not.toContain("## Advanced");
  });
});

describe("bosEnvRegistry", () => {
  it("has unique names", () => {
    const names = bosEnvRegistry.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("renders one row per entry in the environment reference", () => {
    const rendered = renderEnvReference("note");
    for (const entry of bosEnvRegistry) {
      expect(rendered).toContain(`| \`${entry.name}\` |`);
    }
  });
});
