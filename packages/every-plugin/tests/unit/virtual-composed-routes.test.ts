import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { virtualRouteConfigFor } from "../../src/build/ui/virtual-composed-routes";

let tempDir: string;

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

const seed = (map: object) => {
  tempDir = join(tmpdir(), `virtual-routes-${Math.random().toString(36).slice(2)}`);
  const ui = join(tempDir, "ui");
  mkdirSync(join(tempDir, ".bos", "generated"), { recursive: true });
  mkdirSync(join(ui, "src", "routes"), { recursive: true });
  writeFileSync(join(ui, "src", "routes", "__root.tsx"), "export default () => null;");
  writeFileSync(join(tempDir, ".bos", "generated", "composition-map.json"), JSON.stringify(map));
  return ui;
};

const MAP = {
  routes: [
    { id: "ui:home", fullPath: "/", core: true },
    { id: "auth:login", fullPath: "/login", core: false },
    { id: "auth:settings", fullPath: "/settings/profile", core: false },
  ],
};

describe("virtualRouteConfigFor — the composed-routes spike (plan 133)", () => {
  it("builds a root config: physical core subtree + one stub per composed route", () => {
    const ui = seed(MAP);
    const result = virtualRouteConfigFor(ui);
    expect(result).not.toBeNull();
    expect(result!.config.type).toBe("root");
    expect(result!.config.file).toBe("__root.tsx");
    expect(result!.config.children[0]).toEqual({
      type: "physical",
      directory: ".",
      pathPrefix: "",
    });
    expect(result!.config.children.slice(1)).toEqual([
      { type: "route", path: "/login", file: "__composed.gen/auth_login.gen.tsx" },
      { type: "route", path: "/settings/profile", file: "__composed.gen/auth_settings.gen.tsx" },
    ]);
    expect(result!.stubCount).toBe(2);
  });

  it("emits stub route files importing createFileRoute at the composed path", () => {
    const ui = seed(MAP);
    virtualRouteConfigFor(ui);
    const stub = readFileSync(
      join(ui, "src", "routes", "__composed.gen", "auth_login.gen.tsx"),
      "utf8",
    );
    expect(stub).toContain('createFileRoute("/login")');
    expect(stub).toContain("@tanstack/react-router");
  });

  it("is idempotent — reruns rewrite identical stubs", () => {
    const ui = seed(MAP);
    virtualRouteConfigFor(ui);
    const first = readFileSync(join(ui, "src", "routes", "__composed.gen", "auth_login.gen.tsx"));
    virtualRouteConfigFor(ui);
    expect(readFileSync(join(ui, "src", "routes", "__composed.gen", "auth_login.gen.tsx"))).toEqual(
      first,
    );
  });

  it("returns null without a map or with only core routes", () => {
    const ui = seed({ routes: [{ id: "ui:home", fullPath: "/", core: true }] });
    expect(virtualRouteConfigFor(ui)).toBeNull();
    const empty = seed({});
    expect(virtualRouteConfigFor(empty)).toBeNull();
    expect(virtualRouteConfigFor(join(tempDir, "nonexistent"))).toBeNull();
  });

  it("sanitizes route ids into stub file names", () => {
    const ui = seed({
      routes: [{ id: "weird/id:path", fullPath: "/x", core: false }],
    });
    const result = virtualRouteConfigFor(ui)!;
    expect(result.config.children[1]).toMatchObject({
      file: "__composed.gen/weird_id_path.gen.tsx",
    });
    expect(existsSync(join(ui, "src", "routes", "__composed.gen", "weird_id_path.gen.tsx"))).toBe(
      true,
    );
  });
});
