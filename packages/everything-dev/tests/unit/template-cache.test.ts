import "./isolated-registry";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { c as tarCreate } from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadTarball, templateCacheDir } from "../../src/services/resolution/init-source";
import * as httpClient from "../../src/utils/http-client";

const SHA = "a".repeat(40);
const REF = "v2.0.0-rc.49";

let workspace: string;
let cacheDir: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "template-cache-src-"));
  cacheDir = mkdtempSync(join(tmpdir(), "template-cache-store-"));
  mkdirSync(join(workspace, "pkg"), { recursive: true });
  writeFileSync(join(workspace, "pkg", "hello.txt"), "hi\n");
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of [workspace, cacheDir]) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function makeTarball(): Promise<Buffer> {
  const tarballPath = join(workspace, `bundle-${Math.random().toString(36).slice(2)}.tar.gz`);
  await tarCreate({ gzip: true, file: tarballPath, cwd: workspace }, ["pkg"]);
  return readFileSync(tarballPath);
}

function mockFetch(tarball: Buffer, calls: { count: number }): void {
  vi.spyOn(httpClient, "fetchResponse").mockImplementation(async () => {
    calls.count += 1;
    const response = new Response(new Uint8Array(tarball), {
      status: 200,
      headers: { "content-type": "application/x-gzip" },
    });
    Object.defineProperty(response, "url", {
      value: `https://codeload.github.com/o/r/tar.gz/${SHA}`,
    });
    return response;
  });
}

describe("downloadTarball — the release-ref template cache (#1457)", () => {
  it("the first download writes the cache; the second performs zero fetches", async () => {
    const calls = { count: 0 };
    mockFetch(await makeTarball(), calls);

    const first = await downloadTarball("https://github.com/o/r", REF, { cacheDir });
    expect(calls.count).toBe(1);
    expect(first.resolvedRef).toBe(REF);
    expect(first.resolvedSha).toBe(SHA);
    expect(readFileSync(join(first.dir, "hello.txt"), "utf-8")).toBe("hi\n");
    await first.cleanup();

    const cached = join(cacheDir, `${REF}.tar.gz`);
    expect(existsSync(cached)).toBe(true);
    expect(readFileSync(`${cached}.sha`, "utf-8").trim()).toBe(SHA);

    const second = await downloadTarball("https://github.com/o/r", REF, { cacheDir });
    expect(calls.count).toBe(1);
    expect(second.resolvedRef).toBe(REF);
    expect(second.resolvedSha).toBe(SHA);
    expect(readFileSync(join(second.dir, "hello.txt"), "utf-8")).toBe("hi\n");
    await second.cleanup();
  });

  it("a corrupt cache entry is discarded and the same call re-downloads", async () => {
    const calls = { count: 0 };
    mockFetch(await makeTarball(), calls);

    const first = await downloadTarball("https://github.com/o/r", REF, { cacheDir });
    await first.cleanup();
    writeFileSync(join(cacheDir, `${REF}.tar.gz`), "not a tarball");

    const second = await downloadTarball("https://github.com/o/r", REF, { cacheDir });
    expect(calls.count).toBe(2);
    expect(readFileSync(join(second.dir, "hello.txt"), "utf-8")).toBe("hi\n");
    await second.cleanup();
    expect(existsSync(join(cacheDir, `${REF}.tar.gz`))).toBe(true);
  });

  it("the mutable no-ref path never caches", async () => {
    const calls = { count: 0 };
    mockFetch(await makeTarball(), calls);

    const first = await downloadTarball("https://github.com/o/r", undefined, { cacheDir });
    await first.cleanup();
    const second = await downloadTarball("https://github.com/o/r", undefined, { cacheDir });
    await second.cleanup();

    expect(calls.count).toBe(2);
    expect(readdirSync(cacheDir).length).toBe(0);
  });

  it("templateCacheDir lands under ~/.cache/everything-dev/templates", () => {
    expect(templateCacheDir()).toMatch(/[/.]cache[/]everything-dev[/]templates$/);
  });
});
