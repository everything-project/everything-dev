import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { binDirsFor, resolveDirectSpawn } from "../../src/services/dev/dev-entry";

const fixture = fileURLToPath(new URL("../fixtures/dev-entry/", import.meta.url));
const bin = (name: string) => `${fixture}node_modules/.bin/${name}`;

describe("resolveDirectSpawn", () => {
  it("resolves a simple dev script to its bin's absolute path", () => {
    expect(resolveDirectSpawn(fixture, "pnpm", ["run", "dev"])).toEqual({
      command: bin("fake-service"),
      args: ["--port", "4242"],
    });
  });

  it("resolves a node-headed script to the runtime executable", () => {
    expect(resolveDirectSpawn(fixture, "pnpm", ["run", "node-entry"])).toEqual({
      command: process.execPath,
      args: ["./fake-service.mjs", "--port", "4242"],
    });
  });

  it("resolves a workspace-relative path script directly", () => {
    expect(resolveDirectSpawn(fixture, "pnpm", ["run", "path-entry"])).toEqual({
      command: `${fixture}fake-service.mjs`,
      args: [],
    });
  });

  it("keeps the wrapper for compound, env-prefixed, and piped scripts", () => {
    for (const script of ["compound", "env-prefix", "shell-stuff"]) {
      expect(resolveDirectSpawn(fixture, "pnpm", ["run", script])).toBeNull();
    }
  });

  it("keeps the wrapper when the bin does not resolve", () => {
    expect(resolveDirectSpawn(fixture, "pnpm", ["run", "missing-bin"])).toBeNull();
    expect(resolveDirectSpawn(fixture, "pnpm", ["run", "no-such-script"])).toBeNull();
  });

  it("resolves pnpm exec to the bin with the remaining args", () => {
    expect(
      resolveDirectSpawn(fixture, "pnpm", ["exec", "fake-service", "build", "--watch"]),
    ).toEqual({
      command: bin("fake-service"),
      args: ["build", "--watch"],
    });
    expect(resolveDirectSpawn(fixture, "pnpm", ["exec", "no-such-bin", "build"])).toBeNull();
  });

  it("passes non-pnpm commands through untouched", () => {
    expect(resolveDirectSpawn(fixture, process.execPath, ["-e", "1"])).toBeNull();
    expect(resolveDirectSpawn(fixture, "pnpm", ["install"])).toBeNull();
    expect(resolveDirectSpawn(fixture, "pnpm", [])).toBeNull();
  });

  it("binDirsFor walks up to the workspace root's .bin once", () => {
    const dirs = binDirsFor(fixture);
    expect(dirs.some((dir) => dir.endsWith("tests/fixtures/dev-entry/node_modules/.bin"))).toBe(
      true,
    );
  });
});
