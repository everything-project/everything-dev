import { execFileSync } from "node:child_process";
import { mkdtemp, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(import.meta.dirname, "../../../..");

/** One process: load, rewrite the descriptor on disk (mtime moved forward),
 * load again — the second load must re-evaluate, not replay Node's cache. */
const childScript = (probePath: string, secondDomain: string): string => `
  const { writeFile, utimes } = await import("node:fs/promises");
  const { loadAppDescriptorConfig } = await import(${JSON.stringify(join(REPO_ROOT, "packages/everything-dev/src/services/resolution/load.ts"))});
  const first = await loadAppDescriptorConfig(${JSON.stringify(probePath)});
  const body = "export default { name: 'probe', account: 'probe.near', domain: '${secondDomain}' };\\n";
  await writeFile(${JSON.stringify(probePath)}, body);
  const later = new Date(Date.now() + 50);
  await utimes(${JSON.stringify(probePath)}, later, later);
  const second = await loadAppDescriptorConfig(${JSON.stringify(probePath)});
  process.stdout.write(String(first.domain) + "," + String(second.domain));
`;

describe("loadAppDescriptorConfig — same-process rewrite visibility", () => {
  it("a rewritten descriptor re-evaluates in the same process instead of replaying Node's module cache", async () => {
    const dir = await mkdtemp(join(tmpdir(), "descriptor-cache-"));
    const path = join(dir, "probe.app.js");
    await writeFile(
      path,
      "export default { name: 'probe', account: 'probe.near', domain: 'first.dev' };\n",
    );

    const output = execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=development",
        "--input-type=module",
        "-e",
        childScript(path, "second.dev"),
      ],
      { cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000 },
    );
    expect(output).toBe("first.dev,second.dev");

    await unlink(path).catch(() => {});
  }, 180_000);
});
