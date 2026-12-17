import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServiceDescriptorMap } from "../../src/services/dev/service-descriptor";
import {
  planStaticSlots,
  staticSlotEnvOf,
  withStaticSlots,
} from "../../src/services/dev/static-slots";
import type { RuntimeConfig } from "../../src/types";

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
        ui: {
          name: "widget-ui",
          url: `file://${join(root, "plugins", "widget", "ui")}`,
          entry: "/mf-manifest.json",
          source: "local",
          localPath: join(root, "plugins", "widget", "ui"),
          port: 3012,
        },
      },
      legacy: {
        source: "local",
        url: "http://localhost:3013",
        localPath: join(root, "plugins", "legacy"),
        port: 3013,
        dev: { mode: "full" },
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
  tmpRoot = mkdtempSync(join(tmpdir(), "static-slot-test-"));
  const binDir = join(tmpRoot, "node_modules", "every-plugin", "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, "every-plugin-static.mjs"), "export {};\n");
  writeFileSync(
    join(tmpRoot, "bos.config.json"),
    JSON.stringify({ account: "test.test", plugins: {} }),
  );
  for (const dir of [
    join(tmpRoot, "api"),
    join(tmpRoot, "plugins", "auth"),
    join(tmpRoot, "plugins", "votes"),
    join(tmpRoot, "plugins", "widget"),
    join(tmpRoot, "plugins", "widget", "ui", "src", "routes"),
    join(tmpRoot, "plugins", "legacy"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  for (const dir of [
    join(tmpRoot, "api"),
    join(tmpRoot, "plugins", "auth"),
    join(tmpRoot, "plugins", "votes"),
    join(tmpRoot, "plugins", "widget"),
    join(tmpRoot, "plugins", "legacy"),
  ]) {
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

const buildMapWithPlan = (root: string, config = runtimeConfig(root)) =>
  withStaticSlots(buildServiceDescriptorMap(config), planStaticSlots(config, staticSlotEnvOf()), {
    ssr: false,
  }).descriptors;

describe("static slots are the default (plan 069 phase 1 step 3)", () => {
  it("local backend slots reshape to the thin spawn with builder siblings, no flags needed", () => {
    const map = buildMapWithPlan(tmpRoot);
    for (const key of ["api", "auth", "plugin:votes", "plugin:widget"]) {
      const descriptor = map.get(key)!;
      expect(descriptor.command).toBe(process.execPath);
      const args = staticServerArgs(descriptor);
      expect(args[1]).toBe("--dir");
      expect(args[2]).toBe(join(descriptor.localPath!, "dist"));
      expect(args[3]).toBe("--port");
      expect(descriptor.readinessPath).toBe("/health");
      expect(descriptor.env?.BOS_DEV_STATIC).toBe("1");
      expect(map.has(`builder:${key}`)).toBe(true);
    }
    expect(map.get("builder:api")!.args).toEqual([
      "exec",
      "rspack",
      "build",
      "--watch",
      "--mode",
      "development",
    ]);
  });

  it("builderSiblings stamps kind and owner — the only derivation site (#1579)", () => {
    const map = buildMapWithPlan(tmpRoot);
    expect(map.get("builder:api")).toMatchObject({ kind: "watch", owner: "api" });
    expect(map.get("builder:plugin:widget")).toMatchObject({ kind: "watch", owner: "widget" });
    expect(map.get("builder-ui:plugin:widget")).toMatchObject({ kind: "watch", owner: "widget" });
    for (const key of ["host", "ui", "api", "auth", "plugin:votes", "plugin:widget"]) {
      expect(map.get(key)).toMatchObject({ kind: "serve", owner: key.replace(/^plugin:/, "") });
    }
  });

  it('authored dev: { mode: "full" } opts a slot back to the full dev serve', () => {
    const map = buildMapWithPlan(tmpRoot);
    const legacy = map.get("plugin:legacy")!;
    expect(legacy.command).toBe("pnpm");
    expect(legacy.args).toEqual(["run", "dev"]);
    expect(map.has("builder:plugin:legacy")).toBe(false);
  });

  it("host, ui, remote and call-only slots never reshape", () => {
    const map = buildMapWithPlan(tmpRoot);
    for (const key of ["host", "ui", "plugin:remoteWidget", "plugin:callOnly"]) {
      expect(map.get(key)!.command).not.toBe(process.execPath);
    }
    for (const key of ["builder:host", "builder:ui", "builder:plugin:remoteWidget"]) {
      expect(map.has(key)).toBe(false);
    }
  });

  it("production envs never flip", () => {
    const config = {
      ...runtimeConfig(tmpRoot),
      env: "production",
    } as unknown as RuntimeConfig;
    expect(planStaticSlots(config, staticSlotEnvOf()).slots).toEqual([]);
  });

  it("the BOS_DEV_STATIC gate still parses — but authored full outranks it", () => {
    process.env.BOS_DEV_STATIC = "plugin:legacy";
    const map = buildMapWithPlan(tmpRoot);
    expect(map.get("plugin:legacy")!.command).toBe("pnpm");
    expect(map.has("builder:plugin:legacy")).toBe(false);
  });

  it("a key matching only a derived builder unit is reported — it enables no slot", () => {
    process.env.BOS_DEV_STATIC = "api,builder:api";
    const { descriptors: map, unmatchedKeys } = buildApply(tmpRoot);
    expect(map.get("api")!.command).toBe(process.execPath);
    expect(map.has("builder:api")).toBe(true);
    expect(unmatchedKeys).toEqual(["builder:api"]);
    expect(unmatchedKeys.includes("api")).toBe(false);
  });

  it("owner-form and plugin-form keys both match — unmatchedKeys reads kind/owner, not prefixes", () => {
    process.env.BOS_DEV_STATIC = "votes,plugin:votes";
    expect(buildApply(tmpRoot).unmatchedKeys).toEqual([]);
    process.env.BOS_DEV_STATIC = "plugin-ui:votes,ui-static:plugin:votes";
    expect(buildApply(tmpRoot).unmatchedKeys).toEqual([
      "plugin-ui:votes",
      "ui-static:plugin:votes",
    ]);
  });
});

function buildApply(root: string, config = runtimeConfig(root)) {
  return withStaticSlots(
    buildServiceDescriptorMap(config),
    planStaticSlots(config, staticSlotEnvOf()),
    { ssr: false },
  );
}

describe("no-watch static slots (regression/CI shape)", () => {
  it("BOS_NO_WATCH picks one-shot builders — production-shape args, ui build + static serve", () => {
    process.env.BOS_NO_WATCH = "1";
    const map = buildMapWithPlan(tmpRoot);
    expect(map.get("builder:api")!.args).toEqual(["exec", "rspack", "build"]);
    expect(map.get("builder:api")!.kind).toBe("oneshot");
    expect(map.get("builder:api")!.owner).toBe("api");

    const uiBuilder = map.get("builder-ui:plugin:widget")!;
    expect(uiBuilder.kind).toBe("oneshot");
    expect(uiBuilder.owner).toBe("widget");
    expect(uiBuilder.args).toEqual(["exec", "rsbuild", "build", "--config", expect.any(String)]);

    const uiStatic = map.get("ui-static:plugin:widget")!;
    expect(uiStatic.kind).toBe("serve");
    expect(uiStatic.owner).toBe("widget");
    expect(uiStatic.command).toBe(process.execPath);
    expect(staticServerArgs(uiStatic)[3]).toBe("--port");
    expect(uiStatic.port).toBe(3012);
    expect(uiStatic.readinessPath).toBe("/health");
  });

  it("watch mode has no ui-static unit — rsbuild dev serves the ui port itself", () => {
    const map = buildMapWithPlan(tmpRoot);
    expect(map.get("builder-ui:plugin:widget")!.args).toEqual([
      "exec",
      "rsbuild",
      "dev",
      "--config",
      expect.any(String),
    ]);
    expect(map.has("ui-static:plugin:widget")).toBe(false);
  });

  it("ui builders carry no dev stamp — the session tier stamps every unit (#1597)", () => {
    const watchMap = buildMapWithPlan(tmpRoot);
    expect(watchMap.get("builder-ui:plugin:widget")!.env?.BOS_DEV_SERVER).toBeUndefined();
    expect(watchMap.get("builder-ui:plugin:widget")!.env?.BOS_UI_SSR_BUILD).toBeDefined();

    process.env.BOS_NO_WATCH = "1";
    const noWatchMap = buildMapWithPlan(tmpRoot);
    expect(noWatchMap.get("builder-ui:plugin:widget")!.env?.BOS_DEV_SERVER).toBeUndefined();
    expect(noWatchMap.get("builder-ui:plugin:widget")!.env?.BOS_UI_SSR_BUILD).toBeDefined();
  });

  it("backend builders carry no dev stamp either — the stamp moved to the session tier (#1597)", () => {
    const watchMap = buildMapWithPlan(tmpRoot);
    expect(watchMap.get("builder:plugin:widget")!.env?.BOS_DEV_SERVER).toBeUndefined();
    expect(watchMap.get("builder:api")!.env?.BOS_DEV_SERVER).toBeUndefined();

    process.env.BOS_NO_WATCH = "1";
    const noWatchMap = buildMapWithPlan(tmpRoot);
    expect(noWatchMap.get("builder:plugin:widget")!.env?.BOS_DEV_SERVER).toBeUndefined();
    expect(noWatchMap.get("builder:api")!.env?.BOS_DEV_SERVER).toBeUndefined();
  });
});

describe("the static-slot plan is the single source for both consumers", () => {
  it("the plan reads its gate from the injected env, not the process", () => {
    const plan = planStaticSlots(runtimeConfig(tmpRoot), {
      devStatic: "plugin:legacy",
      noWatch: false,
    });
    expect(plan.slots.map((slot) => slot.slotKey)).toEqual([
      "api",
      "auth",
      "plugin:votes",
      "plugin:widget",
    ]);
    expect(plan.requestedKeys).toEqual(["plugin:legacy"]);
  });

  it("the application leaves the built map untouched", () => {
    const config = runtimeConfig(tmpRoot);
    const built = buildServiceDescriptorMap(config);
    const before = new Map(built);
    buildApply(tmpRoot, config);
    expect(built).toEqual(before);
    expect(built.get("api")!.command).toBe("pnpm");
    expect(built.has("builder:api")).toBe(false);
  });
});
