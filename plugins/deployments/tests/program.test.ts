import { Effect } from "effect";
import { run } from "every-plugin/program";
import { describe, expect, it } from "vitest";
import unit from "../src/index";

describe("deployments as a standalone service", () => {
  it("boots the real unit over http and answers health", async () => {
    const instance = new (
      unit as unknown as {
        initialize: Parameters<typeof run>[0]["initialize"];
        createRouter: Parameters<typeof run>[0]["createRouter"];
      }
    )();

    const server = await run(
      instance,
      {
        pluginId: "deployments",
        variables: {
          substrate: "docker",
          region: undefined,
          data: "pglite",
          neonOrgId: undefined,
        },
        secrets: {},
      },
      { port: 0 },
    );

    const health = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true });

    await server.close();
  }, 30_000);
});
