import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createPluginRuntime } from "every-plugin/runtime";
import sirv from "sirv";
import { describe, expect, it } from "vitest";

describe("bare remote URL", () => {
  it("loads a plugin from a bare bundle URL with real Module Federation", async () => {
    const serve = sirv(fileURLToPath(new URL("../fixtures/test-plugin/dist", import.meta.url)), {
      dev: true,
    });
    const server = createServer((req, res) => serve(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const runtime = createPluginRuntime({
      registry: { "test-plugin": { remote: `http://127.0.0.1:${port}/` } },
      secrets: { API_KEY: "test-api-key-value" },
    });

    try {
      const { createClient } = await runtime.usePlugin("test-plugin", {
        variables: { baseUrl: "http://localhost:1337", timeout: 5000 },
        secrets: { apiKey: "test-api-key-value" },
      });
      const result = await createClient().getById({ id: "bare-url" });
      expect(result.item.externalId).toBe("bare-url");
    } finally {
      await runtime.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30000);
});
