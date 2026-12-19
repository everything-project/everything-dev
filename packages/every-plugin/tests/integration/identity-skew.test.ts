import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createPluginRuntime } from "every-plugin/runtime";
import sirv from "sirv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { snapshotFixtureDist } from "../setup/fixture-snapshot";

/**
 * The plan's enforce-list strictVersion loudness guarantee: a plugin built
 * against a different Effect-critical singleton version refuses at
 * REGISTRATION — the refusal names the singleton and BOTH versions (the
 * runtime's expectation and the remote's embedded one), never the federation
 * runtime's cryptic negotiation error mid-load.
 */

const DIST = snapshotFixtureDist();

describe("identity skew — the register-time gate is loud", () => {
  let server: ReturnType<typeof createServer>;
  let base: string;

  beforeAll(async () => {
    const serve = sirv(DIST, { dev: true });
    server = createServer((req, res) => {
      if (req.url === "/mf-manifest.json") {
        // Serve the fixture manifest with one Effect-critical singleton
        // skewed — the shape a plugin rebuilt against an older dependency
        // set publishes.
        const manifest = JSON.parse(readFileSync(`${DIST}/mf-manifest.json`, "utf8")) as {
          shared?: Array<{ name: string; version?: string; requiredVersion?: string }>;
        };
        manifest.shared = [
          ...(manifest.shared ?? []).filter((entry) => entry.name !== "effect"),
          { name: "effect", version: "0.0.1-test-skew", requiredVersion: "0.0.1-test-skew" },
        ];
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(manifest));
        return;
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

  it("a skewed Effect-critical singleton refuses at registration with both versions named", async () => {
    const runtime = createPluginRuntime({
      registry: { "test-plugin": { remote: base } },
      secrets: { API_KEY: "test-api-key-value" },
    });
    try {
      const error = await runtime.usePlugin("test-plugin", config).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(error).toBeDefined();
      const rendered = `${String(error)} ${error instanceof Error ? (error.stack ?? "") : ""}`;
      expect(rendered).toContain("effect");
      expect(rendered).toContain("0.0.1-test-skew");
    } finally {
      await runtime.shutdown();
    }
  }, 30000);
});
