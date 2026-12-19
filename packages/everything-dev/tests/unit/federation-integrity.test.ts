import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntegrityRegistry } from "../../src/services/deploy/integrity";
import {
  clearRemoteVersionCache,
  resolvedIntegrityMap,
  resolveRemoteVersion,
} from "../../src/services/deploy/version-manifest";

let sandbox: string;
const originalCwd = process.cwd();

beforeEach(() => {
  clearRemoteVersionCache();
  sandbox = mkdtempSync(join(tmpdir(), "federation-integrity-"));
  process.chdir(sandbox);
});

afterEach(() => {
  process.chdir(originalCwd);
  rmSync(sandbox, { recursive: true, force: true });
  vi.resetModules();
  vi.doUnmock("@module-federation/enhanced/runtime");
});

const sriOf = (content: string): string =>
  `sha384-${createHash("sha384").update(content).digest("base64")}`;

const base = "https://cdn.test/bundles/a.test/gw.test/registry/";
const dirId = "0123456789abcdef";
const dir = `versions/${dirId}`;
const entryName = "remoteEntry.8f3a.js";
const chunkName = "__federation_expose_admin.js";

const entryBytes = "the container entry";
const chunkBytes = "the lazily-fetched admin chunk";

const manifestDoc = (): string =>
  JSON.stringify({
    version: "8f3ac1d2feedbeef",
    entry: entryName,
    entryIntegrity: sriOf(entryBytes),
    dir,
    files: {
      [entryName]: sriOf(entryBytes),
      [chunkName]: sriOf(chunkBytes),
    },
  });

const objects = (): Record<string, string> => ({
  [`${base}versions/8f3ac1d2feedbeef.json`]: manifestDoc(),
  [`${base}${dir}/${entryName}`]: entryBytes,
  [`${base}${dir}/${chunkName}`]: chunkBytes,
});

const fixtureCdn = (objectsById: Record<string, string>) =>
  (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = objectsById[url];
    return body === undefined
      ? new Response("not found", { status: 404 })
      : new Response(body, { status: 200 });
  }) as typeof fetch;

const digest = { manifest: "versions/8f3ac1d2feedbeef.json", integrity: sriOf(manifestDoc()) };

beforeEach(() => {
  clearRemoteVersionCache();
});

describe("the integrity registry — keys by the resolved artifact URLs (#642)", () => {
  it("keys the registry by the resolved hashed URLs the runtime fetches, never fixed names", async () => {
    const registry = new IntegrityRegistry();
    const resolved = await resolveRemoteVersion({
      base,
      digest,
      fetchImpl: fixtureCdn(objects()),
    });
    for (const [url, integrity] of Object.entries(resolvedIntegrityMap(resolved))) {
      registry.register(url, integrity);
    }
    expect(registry.get(`${base}${dir}/${entryName}`)).toBe(sriOf(entryBytes));
    expect(registry.get(`${base}${dir}/${chunkName}`)).toBe(sriOf(chunkBytes));
    expect(registry.get(resolveEntryName(base))).toBeUndefined();
  });
});
function resolveEntryName(slotBase: string): string {
  return `${slotBase.replace(/\/$/, "")}/remoteEntry.js`;
}
