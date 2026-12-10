import { describe, expect, it, vi } from "vitest";
import {
  advancedCatalog,
  commandCatalog,
  frontDoorCatalog,
  frontDoorOrder,
} from "../../src/cli/catalog";
import { printCommandHelp, printHelp } from "../../src/cli/help";
import { cliCommandMeta } from "../../src/contract";

describe("front door", () => {
  it("lists exactly the metas that declare a frontDoor line, in loop order", () => {
    const metaKeys = Object.entries(cliCommandMeta)
      .filter(([, meta]) => meta.frontDoor !== undefined)
      .map(([key]) => key)
      .sort();
    expect([...frontDoorOrder].sort()).toEqual(metaKeys);
    expect([...frontDoorOrder]).toEqual(["init", "pluginAdd", "dev", "check", "deploy"]);
  });

  it("resolves every front-door key from the command catalog with a help line", () => {
    expect(frontDoorCatalog).toHaveLength(frontDoorOrder.length);
    for (const [index, command] of frontDoorCatalog.entries()) {
      expect(command.key).toBe(frontDoorOrder[index]);
      expect(command.meta.frontDoor).toBeTruthy();
    }
  });

  it("partitions the catalog — five in front, the rest advanced, none lost", () => {
    expect(frontDoorCatalog.length + advancedCatalog.length).toBe(commandCatalog.length);
    const frontKeys = new Set(frontDoorCatalog.map((command) => command.key));
    for (const command of advancedCatalog) expect(frontKeys.has(command.key)).toBe(false);
    expect(
      [...frontDoorCatalog, ...advancedCatalog].sort((a, b) => a.key.localeCompare(b.key)),
    ).toEqual([...commandCatalog].sort((a, b) => a.key.localeCompare(b.key)));
  });

  it("help output leads with the five and groups the rest under Advanced", () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    try {
      printHelp();
    } finally {
      spy.mockRestore();
    }
    const output = written.join("");

    expect(output.startsWith("everything.dev — five commands run the loop")).toBe(true);
    const advancedIndex = output.indexOf("Advanced — every other command");
    expect(advancedIndex).toBeGreaterThan(0);

    for (const command of frontDoorCatalog) {
      const lineIndex = output.indexOf(`  bos ${command.commandPath.join(" ")}`);
      expect(lineIndex).toBeGreaterThan(0);
      expect(lineIndex).toBeLessThan(advancedIndex);
    }
    for (const command of advancedCatalog) {
      const lineIndex = output.indexOf(`  bos ${command.commandPath.join(" ")}`);
      expect(lineIndex).toBeGreaterThan(advancedIndex);
    }
    expect(
      output
        .trimEnd()
        .endsWith(
          `${commandCatalog.length} commands; 'everything-dev' and 'bos' are the same CLI.`,
        ),
    ).toBe(true);
  });

  it("per-command help names the loop for front-door commands only", () => {
    const capture = (fn: () => void): string => {
      const written: string[] = [];
      const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });
      try {
        fn();
      } finally {
        spy.mockRestore();
      }
      return written.join("");
    };

    const initHelp = capture(() => printCommandHelp(frontDoorCatalog[0]!));
    expect(initHelp).toContain("one of the five loop commands");

    const advanced = advancedCatalog[0];
    if (advanced) {
      const advancedHelp = capture(() => printCommandHelp(advanced));
      expect(advancedHelp).not.toContain("one of the five loop commands");
    }
  });
});
