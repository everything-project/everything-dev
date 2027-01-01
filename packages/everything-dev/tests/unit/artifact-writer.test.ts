import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { writeArtifactIfChanged } from "../../src/services/codegen/artifact-writer";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "artifact-writer-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("writeArtifactIfChanged (the one write path, #1459)", () => {
  it("creates missing parents and writes when the file is absent", () => {
    const path = join(dir, "deep", "nested", "artifact.ts");
    expect(writeArtifactIfChanged(path, "export const a = 1;\n")).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("export const a = 1;\n");
  });

  it("returns false and leaves bytes untouched when content matches", () => {
    const path = join(dir, "artifact.ts");
    writeArtifactIfChanged(path, "same\n");
    expect(writeArtifactIfChanged(path, "same\n")).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("same\n");
  });

  it("rewrites when content differs", () => {
    const path = join(dir, "artifact.ts");
    writeArtifactIfChanged(path, "old\n");
    expect(writeArtifactIfChanged(path, "new\n")).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("new\n");
  });
});
