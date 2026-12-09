import { describe, expect, it } from "vitest";
import { EveryPluginBuild } from "../../src/build/rspack/plugin";

function makeCompiler() {
  return { options: { context: process.cwd() } as Record<string, any>, hooks: {} };
}

const rulesFor = (compiler: { options: { module?: { rules?: any[] } } }, path: string) =>
  (compiler.options.module?.rules ?? []).filter(
    (rule) =>
      typeof rule === "object" &&
      rule !== null &&
      "test" in rule &&
      rule.test instanceof RegExp &&
      rule.test.test(path) &&
      !(rule.exclude instanceof RegExp && rule.exclude.test(path)),
  );

describe("EveryPluginBuild typescript loader rules", () => {
  it("parses declaration files inside node_modules — no exclude on the .d.ts rule", () => {
    const compiler = makeCompiler();
    (new EveryPluginBuild({ dts: false }) as any).ensureTypeScriptLoader(compiler);

    const declarationRules = rulesFor(compiler, "node_modules/esbuild/lib/main.d.ts");
    expect(declarationRules.length).toBeGreaterThan(0);
    for (const rule of declarationRules) {
      expect(rule.use).toBe("builtin:swc-loader");
      expect(rule.exclude).toBeUndefined();
    }
  });

  it("keeps node_modules excluded from the plain ts loader", () => {
    const compiler = makeCompiler();
    (new EveryPluginBuild({ dts: false }) as any).ensureTypeScriptLoader(compiler);

    const plainRules = rulesFor(compiler, "node_modules/left-pad/index.ts");
    expect(plainRules).toEqual([]);
  });

  it("does not add ts rules when the workspace defines its own", () => {
    const compiler = makeCompiler();
    const existing = { test: /\.tsx?$/, use: "builtin:swc-loader" };
    compiler.options.module = { rules: [existing] };
    (new EveryPluginBuild({ dts: false }) as any).ensureTypeScriptLoader(compiler);

    expect(
      compiler.options.module?.rules?.filter(
        (rule: any) => rule !== existing && rule.type !== "json",
      ),
    ).toEqual([]);
    expect(rulesFor(compiler, "node_modules/esbuild/lib/main.d.ts")).toEqual([existing]);
  });
});
