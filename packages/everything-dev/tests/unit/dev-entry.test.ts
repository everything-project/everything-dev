import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { binDirsFor, resolveDirectSpawn } from "../../src/services/dev/dev-entry";

const makeFixtureWorkspace = (): string => {
  const root = mkdtempSync(join(tmpdir(), "dev-entry-"));
  mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(root, "node_modules", ".bin", "fake-service"), "#!/usr/bin/env node\n", {
    mode: 0o755,
  });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      scripts: {
        dev: "fake-service --port 4242",
        "node-entry": "node ./fake-service.mjs --port 4242",
        "path-entry": "./fake-service.mjs",
        compound: "fake-service build && fake-service preview",
        "env-prefix": "PORT=5 fake-service",
        "shell-stuff": "fake-service | grep x",
        "missing-bin": "no-such-bin --x",
      },
    }),
  );
  return root;
};

describe("resolveDirectSpawn", () => {
  it("resolves a simple dev script to its bin's absolute path", () => {
    const root = makeFixtureWorkspace();
    try {
      expect(resolveDirectSpawn(root, "pnpm", ["run", "dev"])).toEqual({
        command: join(root, "node_modules", ".bin", "fake-service"),
        args: ["--port", "4242"],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves a node-headed script to the runtime executable", () => {
    const root = makeFixtureWorkspace();
    try {
      expect(resolveDirectSpawn(root, "pnpm", ["run", "node-entry"])).toEqual({
        command: process.execPath,
        args: ["./fake-service.mjs", "--port", "4242"],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves a workspace-relative path script directly", () => {
    const root = makeFixtureWorkspace();
    try {
      writeFileSync(join(root, "fake-service.mjs"), "#!/usr/bin/env node\n", { mode: 0o755 });
      expect(resolveDirectSpawn(root, "pnpm", ["run", "path-entry"])).toEqual({
        command: join(root, "fake-service.mjs"),
        args: [],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the wrapper for compound, env-prefixed, and piped scripts", () => {
    const root = makeFixtureWorkspace();
    try {
      for (const script of ["compound", "env-prefix", "shell-stuff"]) {
        expect(resolveDirectSpawn(root, "pnpm", ["run", script])).toBeNull();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the wrapper when the bin does not resolve", () => {
    const root = makeFixtureWorkspace();
    try {
      expect(resolveDirectSpawn(root, "pnpm", ["run", "missing-bin"])).toBeNull();
      expect(resolveDirectSpawn(root, "pnpm", ["run", "no-such-script"])).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves pnpm exec to the bin with the remaining args", () => {
    const root = makeFixtureWorkspace();
    try {
      expect(
        resolveDirectSpawn(root, "pnpm", ["exec", "fake-service", "build", "--watch"]),
      ).toEqual({
        command: join(root, "node_modules", ".bin", "fake-service"),
        args: ["build", "--watch"],
      });
      expect(resolveDirectSpawn(root, "pnpm", ["exec", "no-such-bin", "build"])).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("passes non-pnpm commands through untouched", () => {
    const root = makeFixtureWorkspace();
    try {
      expect(resolveDirectSpawn(root, process.execPath, ["-e", "1"])).toBeNull();
      expect(resolveDirectSpawn(root, "pnpm", ["install"])).toBeNull();
      expect(resolveDirectSpawn(root, "pnpm", [])).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("binDirsFor walks up to the workspace root's .bin once", () => {
    const root = makeFixtureWorkspace();
    try {
      const nested = join(root, "nested", "deeper");
      mkdirSync(nested, { recursive: true });
      const dirs = binDirsFor(nested);
      expect(dirs).toContain(join(root, "node_modules", ".bin"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
