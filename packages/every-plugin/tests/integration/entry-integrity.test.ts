import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { computeSri } from "every-plugin/integrity";
import { createPluginRuntime } from "every-plugin/runtime";
import sirv from "sirv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { snapshotFixtureDist } from "../setup/fixture-snapshot";

const causeMessages = (error: unknown): string => {
  if (!error || typeof error !== "object") return String(error ?? "");
  const own = error as { message?: unknown; cause?: unknown; detail?: unknown };
  const parts = [
    typeof own.message === "string" ? own.message : "",
    typeof own.detail === "string" ? own.detail : "",
  ];
  return `${parts.filter(Boolean).join(" ")} ${causeMessages(own.cause)}`.trim();
};

const causeTags = (error: unknown): string[] =>
  error && typeof error === "object"
    ? [
        String((error as { _tag?: string })._tag ?? (error as Error).name),
        ...causeTags((error as { cause?: unknown }).cause),
      ]
    : [];

const DIST = snapshotFixtureDist();

describe("entryIntegrity", () => {
  let server: ReturnType<typeof createServer>;
  let base: string;
  let entryFile: string;
  let entrySri: string;
  let entryFetches = 0;
  let tampered = false;

  beforeAll(async () => {
    entryFile = JSON.parse(readFileSync(`${DIST}/mf-manifest.json`, "utf8")).metaData.remoteEntry
      .name;
    entrySri = computeSri(readFileSync(`${DIST}/${entryFile}`));
    const serve = sirv(DIST, { dev: true });
    server = createServer((req, res) => {
      if (req.url === `/${entryFile}`) {
        entryFetches++;
        if (tampered) {
          res.setHeader("content-type", "application/javascript");
          res.end(`${readFileSync(`${DIST}/${entryFile}`, "utf8")}\n// tampered`);
          return;
        }
      }
      serve(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const config = {
    variables: { baseUrl: "http://localhost:1337", timeout: 5000 },
    secrets: { apiKey: "test-api-key-value" },
  };
  const runtimeFor = (entryIntegrity: string | undefined, remote = base) =>
    createPluginRuntime({
      registry: {
        "test-plugin": {
          remote: entryIntegrity ? { url: remote, integrity: entryIntegrity } : remote,
        },
      },
      secrets: { API_KEY: "test-api-key-value" },
    });

  const load = async (entryIntegrity: string | undefined, remote = base) => {
    const runtime = runtimeFor(entryIntegrity, remote);
    try {
      const { createClient } = await runtime.usePlugin("test-plugin", config);
      return await createClient().getById({ id: "pinned" });
    } finally {
      await runtime.shutdown();
    }
  };

  it("refuses a remote entry that doesn't match its pin, and the fallback candidate too", async () => {
    const error = await load(`sha384-${"A".repeat(64)}`).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(causeMessages(error)).toContain(`${base}mf-manifest.json`);
    expect(causeMessages(error)).toContain(`${base}remoteEntry.js`);
    expect(causeMessages(error)).toContain("integrity mismatch");
    expect(causeMessages(error)).toContain(`expected sha384-${"A".repeat(64)}`);
    expect(causeTags(error)).toContain("IntegrityMismatch");
  }, 30000);

  it("loads a remote entry that matches its pin", async () => {
    const result = await load(entrySri);
    expect(result.item.externalId).toBe("pinned");
  }, 30000);

  it("loads a pinned entry URL directly, as resolveRegistryKey returns it", async () => {
    const result = await load(entrySri, `${base}${entryFile}`);
    expect(result.item.externalId).toBe("pinned");
  }, 30000);

  it("refuses to pin a remote this process already runs under another pin", async () => {
    await load(entrySri);
    const error = await load(`sha384-${"B".repeat(64)}`).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(causeMessages(error)).toMatch(/already runs .* not verified under this pin/);
    expect(causeTags(error)).toContain("RemoteReconcileError");
  }, 30000);

  it("refuses a pin that conflicts with one a live runtime holds", async () => {
    await load(entrySri);
    const first = runtimeFor(entrySri);
    const holder = runtimeFor(entrySri);
    try {
      await first.usePlugin("test-plugin", config);
      await holder.usePlugin("test-plugin", config);
      await first.shutdown();
      const error = await load(`sha384-${"C".repeat(64)}`).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(String(error)).toContain("pinned differently by a live runtime");
      expect(causeTags(error)).toContain("RemoteReconcileError");
    } finally {
      await holder.shutdown();
    }
  }, 30000);

  it("never loads a runtime's entry under another runtime's pin, or unpinned", async () => {
    const [bogus] = await Promise.allSettled([
      load(`sha384-${"C".repeat(64)}`),
      load(entrySri),
      load(undefined),
    ]);
    expect(bogus.status).toBe("rejected");
  }, 30000);

  it("doesn't refetch an entry a later runtime pins the same way", async () => {
    await load(entrySri, `${base}${entryFile}`);
    const fetched = entryFetches;
    await load(entrySri, `${base}${entryFile}`);
    expect(entryFetches).toBe(fetched);
  }, 30000);

  it("checks the entry again when a reload refetches it", async () => {
    const runtime = runtimeFor(entrySri, `${base}${entryFile}`);
    try {
      await runtime.usePlugin("test-plugin", config);
      tampered = true;
      const error = await runtime.reloadPlugin("test-plugin", config).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(causeTags(error)).toContain("IntegrityMismatch");
    } finally {
      tampered = false;
      await runtime.shutdown();
    }
  }, 30000);

  it("refuses to pin a remote this process already runs unpinned", async () => {
    const unpinned = runtimeFor(undefined, `${base}${entryFile}`);
    try {
      await unpinned.usePlugin("test-plugin", config);
      await unpinned.reloadPlugin("test-plugin", config);
    } finally {
      await unpinned.shutdown();
    }
    const error = await load(entrySri, `${base}${entryFile}`).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(causeMessages(error)).toMatch(/already runs .* not verified under this pin/);
    expect(causeTags(error)).toContain("RemoteReconcileError");
  }, 30000);
});
