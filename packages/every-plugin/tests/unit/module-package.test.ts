import { createHash } from "node:crypto";
import fs from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { emitModulePackage } from "../../src/build/module-package";

const TEMPLATE_WORKSPACE = join(
  fileURLToPath(new URL("../../../../plugins/_template", import.meta.url)),
);

describe("emitModulePackage — the publisher half of the install contract", () => {
  it("emits the canonical contract.json whose hash is the record's pin, and a typed index.d.ts", async () => {
    const outcome = await emitModulePackage(TEMPLATE_WORKSPACE);
    if (outcome.status !== "emitted") {
      throw new Error(`expected emission, skipped: ${outcome.reason}`);
    }

    const bytes = fs.readFileSync(join(TEMPLATE_WORKSPACE, "dist/module/contract.json"), "utf8");
    expect(outcome.contractHash).toBe(createHash("sha256").update(bytes).digest("hex"));

    const parsed = JSON.parse(bytes) as { procedures: Record<string, unknown> };
    expect(Object.keys(parsed.procedures).length).toBeGreaterThan(0);

    const dts = fs.readFileSync(join(TEMPLATE_WORKSPACE, "dist/module/index.d.ts"), "utf8");
    expect(dts).toContain(`export declare const contractHash: "${outcome.contractHash}"`);
    expect(dts).toContain("ModuleTag<");
    expect(dts).toContain("ContractRouterClient<typeof ContractType>");
  });

  it("skips loud on workspaces without a contract", async () => {
    const outcome = await emitModulePackage(
      join(fileURLToPath(new URL("./fixtures", import.meta.url))),
    );
    expect(outcome.status).toBe("skipped");
    if (outcome.status === "skipped") {
      expect(outcome.reason).toContain("no src/contract.ts");
    }
  });
});
