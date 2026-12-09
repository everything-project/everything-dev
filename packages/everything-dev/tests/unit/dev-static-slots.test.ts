import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServiceDescriptorMap } from "../../src/services/dev/service-descriptor";
import { applyStaticSlotPlan, staticSlotCandidates } from "../../src/services/dev/static-slots";
import type { RuntimeConfig } from "../../src/types";

const buildMapWithPlan = (root: string) => {
  const map = buildServiceDescriptorMap(runtimeConfig(root));
  applyStaticSlotPlan(map, runtimeConfig(root));
  return map;
};

const runtimeConfig = (root: string) =>
  ({
    env: "development",
    host: { source: "remote", url: "https://prod.example", remoteUrl: "https://prod.example" },
    api: {
      source: "local",
      url: "http://localhost:3001",
      localPath: join(root, "api"),
      port: 3001,
    },
    auth: {
      source: "local",
      url: "http://localhost:3002",
      localPath: join(root, "plugins", "auth"),
      port: 3002,
    },
    ui: { source: "remote", url: "https://prod.example/ui" },
    plugins: {
      votes: {
        source: "local",
        url: "http://localhost:3010",
        localPath: join(root, "plugins", "votes"),
        port: 3010,
      },
      widget: {
        source: "local",
        url: "http://localhost:3011",
        localPath: join(root, "plugins", "widget"),
        port: 3011,
        dev: { mode: "static" },
      },
      remoteWidget: { source: "remote", url: "https://prod.example/widgets" },
      callOnly: {
        source: "remote",
        url: "https://prod.example/call-only",
        contractUrl: "https://prod.example/contract",
      },
    },
  }) as unknown as RuntimeConfig;

const originalCwd = process.cwd();
let tmpRoot: string;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), "shell-slot-test-"));
  const binDir = join(tmpRoot, "node_modules", "every-plugin", "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, "every-plugin-static.mjs"), "export {};\n");
  for (const dir of [
    join(tmpRoot, "api"),
    join(tmpRoot, "plugins", "auth"),
    join(tmpRoot, "plugins", "votes"),
    join(tmpRoot, "plugins", "widget"),
  ]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "rspack.config.js"), "export {};\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "0.0.0" }));
  }
  process.chdir(tmpRoot);
});

afterEach(() => {
  process.chdir(originalCwd);
  rmSync(tmpRoot, { recursive: true, force: true });
  delete process.env.BOS_DEV_STATIC;
  delete process.env.BOS_NO_WATCH;
});

const staticServerArgs = (descriptor: { args?: string[] }) => {
  expect(descriptor.args?.[0]).toContain("every-plugin-static.mjs");
  return descriptor.args!;
};

describe("BOS_DEV_STATIC slot gating (plan 069 phase 1)", () => {
  it("off by default — backend slots keep their pnpm/dev chain", () => {
    const map = buildMapWithPlan(tmpRoot);
    expect(map.get("api")!.command).toBe("pnpm");
    expect(map.get("plugin:votes")!.args).toEqual(["run", "dev"]);
    expect(map.get("api")!.env?.BOS_DEV_STATIC).toBeUndefined();
    expect(map.has("builder:api")).toBe(false);
  });

  it('BOS_DEV_STATIC="*" reshapes local backend slots to the thin static-server spawn', () => {
    process.env.BOS_DEV_STATIC = "*";
    const map = buildMapWithPlan(tmpRoot);
    for (const key of ["api", "auth", "plugin:votes"]) {
      const descriptor = map.get(key)!;
      expect(descriptor.command).toBe(process.execPath);
      const args = staticServerArgs(descriptor);
      expect(args[1]).toBe("--dir");
      expect(args[2]).toBe(join(descriptor.localPath!, "dist"));
      expect(args[3]).toBe("--port");
      expect(args[5]).toBe("--name");
      expect(descriptor.env?.BOS_DEV_STATIC).toBe("1");
    }
  });

  it("the child serve handshake value is not an all-slots synonym", () => {
    process.env.BOS_DEV_STATIC = "1";
    const map = buildMapWithPlan(tmpRoot);
    for (const key of ["api", "auth", "plugin:votes"]) {
      expect(map.get(key)!.command).toBe("pnpm");
    }
  });

  it("a comma-separated key list flips only the listed slots", () => {
    process.env.BOS_DEV_STATIC = "votes";
    const map = buildMapWithPlan(tmpRoot);
    expect(map.get("plugin:votes")!.command).toBe(process.execPath);
    expect(map.get("api")!.command).toBe("pnpm");
    expect(map.get("auth")!.command).toBe("pnpm");
  });

  it("never statically serves remote slots or call-only attachments", () => {
    process.env.BOS_DEV_STATIC = "*";
    const map = buildMapWithPlan(tmpRoot);
    for (const key of ["plugin:remoteWidget", "plugin:callOnly"]) {
      const descriptor = map.get(key)!;
      expect(descriptor.command).not.toBe(process.execPath);
    }
    expect(map.get("ui")!.command).toBe("pnpm");
  });

  it("a key matching only a derived builder unit warns — it enables no slot", () => {
    const warnings: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((message: string) => {
      warnings.push(message);
    });
    try {
      process.env.BOS_DEV_STATIC = "api,builder:api";
      const map = buildMapWithPlan(tmpRoot);
      expect(map.get("api")!.command).toBe(process.execPath);
      expect(map.has("builder:api")).toBe(true);
      expect(
        warnings.some((line) => line.includes('"builder:api" matched no local backend slot')),
      ).toBe(true);
      expect(warnings.some((line) => line.includes('"api" matched'))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('authored dev: { mode: "static" } (#1212)', () => {
  it("flips only the authored slot — no env gate involved", () => {
    const map = buildMapWithPlan(tmpRoot);
    const widget = map.get("plugin:widget")!;
    expect(widget.command).toBe(process.execPath);
    expect(staticServerArgs(widget)[0]).toContain("every-plugin-static.mjs");
    for (const key of ["api", "auth", "plugin:votes"]) {
      expect(map.get(key)!.command).toBe("pnpm");
    }
  });
});

describe("builders re-parented onto the supervisor (#1212)", () => {
  it("a static slot gains an rspack builder sibling and loses its builder children", () => {
    process.env.BOS_DEV_STATIC = "*";
    const map = buildMapWithPlan(tmpRoot);
    const builder = map.get("builder:plugin:votes");
    expect(builder).toBeDefined();
    expect(builder!.builder).toBe(true);
    expect(builder!.command).toBe("pnpm");
    expect(builder!.args).toEqual(["exec", "rspack", "build", "--watch", "--mode", "development"]);
    expect(builder!.port).toBe(0);
    expect(builder!.localPath).toBe(join(tmpRoot, "plugins", "votes"));
    expect(map.has("builder-ui:plugin:votes")).toBe(false);
  });

  it("builder keys ride the spawnable key set", () => {
    process.env.BOS_DEV_STATIC = "*";
    const map = buildMapWithPlan(tmpRoot);
    for (const key of [
      "builder:api",
      "builder:auth",
      "builder:plugin:votes",
      "builder:plugin:widget",
    ]) {
      expect(map.has(key)).toBe(true);
    }
    expect(map.has("builder:plugin:remoteWidget")).toBe(false);
    expect(map.has("builder:plugin:callOnly")).toBe(false);
    expect(map.has("builder:ui")).toBe(false);
    expect(map.has("builder:host")).toBe(false);
  });
});

describe("no-watch stacks keep the legacy shape", () => {
  it("BOS_NO_WATCH skips the reshape entirely", () => {
    process.env.BOS_DEV_STATIC = "*";
    process.env.BOS_NO_WATCH = "1";
    expect(staticSlotCandidates(runtimeConfig(tmpRoot))).toEqual([]);
    const map = buildMapWithPlan(tmpRoot);
    expect(map.get("api")!.command).toBe("pnpm");
    expect(map.has("builder:api")).toBe(false);
  });
});
