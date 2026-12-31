import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readSourceSnapshot, SourceSnapshotError } from "../../src/services/deploy/source-snapshot";

const dirs: string[] = [];
const fixture = async (files: Record<string, string>, config = "export default {}\n") => {
  const dir = await mkdtemp(path.join(tmpdir(), "bos-source-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const absolute = path.join(dir, name);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  await writeFile(path.join(dir, "bos.app.ts"), config);
  return dir;
};

afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe("readSourceSnapshot — the git-mirror adapter's manual path", () => {
  it("reads the authored config and the authored surface, skipping vendor dirs", async () => {
    const dir = await fixture({
      "ui/src/routes/index.tsx": "export default () => null\n",
      "api/src/contract.ts": "export const contract = {}\n",
      "node_modules/left-pad/index.js": "junk\n",
      ".bos/logs/boot.log": "junk\n",
      ".env": "SECRET=1\n",
      "scratch.log": "junk\n",
    });
    const snapshot = await readSourceSnapshot(dir);
    expect(snapshot.config).toBe("export default {}\n");
    const paths = snapshot.files.map((file) => file.path).sort();
    expect(paths).toContain("ui/src/routes/index.tsx");
    expect(paths).toContain("api/src/contract.ts");
    expect(paths.some((filePath) => filePath.includes("node_modules"))).toBe(false);
    expect(paths.some((filePath) => filePath.startsWith(".bos"))).toBe(false);
    expect(snapshot.skipped.join("\n")).toContain(".env");
  });

  it("decodes to verifiable bytes — base64 round-trips", async () => {
    const dir = await fixture({ "README.md": "# hi\n" });
    const snapshot = await readSourceSnapshot(dir);
    const readme = snapshot.files.find((file) => file.path === "README.md");
    expect(readme).toBeDefined();
    expect(Buffer.from(readme!.contentBase64, "base64").toString("utf8")).toBe("# hi\n");
  });

  it("fails loud without an authored config", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bos-source-"));
    dirs.push(dir);
    await expect(readSourceSnapshot(dir)).rejects.toBeInstanceOf(SourceSnapshotError);
  });
});
