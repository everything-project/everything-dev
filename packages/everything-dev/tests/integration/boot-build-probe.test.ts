import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const KEPT = "/var/folders/96/1h90r2015xg_h00_1fcyy4ch0000gn/T/bos-init-minimal-VmMhLo";

describe("spawn probe", () => {
  it("bos build from the kept child, vitest env", { timeout: 900_000 }, async () => {
    expect(existsSync(join(KEPT, "node_modules", ".bin", "bos"))).toBe(true);
    const result = await new Promise<{ code: number; out: string }>((resolve) => {
      let out = "";
      const child = spawn(join(KEPT, "node_modules", ".bin", "bos"), ["build"], {
        cwd: KEPT,
        stdio: "pipe",
      });
      child.stdout?.on("data", (d) => (out += d.toString()));
      child.stderr?.on("data", (d) => (out += d.toString()));
      child.on("close", (code) => resolve({ code: code ?? -1, out }));
      child.on("error", (err) => resolve({ code: -2, out: String(err) }));
    });
    console.error(`[probe] code=${result.code} tail=\n${result.out.slice(-1500)}`);
    expect(result.code).toBe(0);
  });
});
