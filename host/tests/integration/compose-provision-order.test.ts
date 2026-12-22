import path from "node:path";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterModule, RuntimeConfig } from "@/types";
import { createTestApiClient } from "../helpers/api-client";
import { ensureUiServerDistBuild } from "../helpers/bundled-ssr-module";
import { buildCompositionRuntime, UI_NAMES } from "../helpers/compose-runtime";
import {
  buildTestClientRuntimeConfig,
  createMockAuthClient,
  loadTestRuntimeConfig,
} from "../helpers/runtime-config";
import { consumeStream } from "../helpers/ssr-stream";
import { type StaticDistServer, startStaticDistServer } from "../helpers/static-dist-server";

/**
 * Provision order-immunity at the compose level — the #1590 regression: the
 * consumer container is the FIRST thing a fresh compose generation loads, so
 * provision must precede every container init. The compose runtime spawns
 * its instance with the UI shared map AT CREATION (ADR 0049 §7), the share
 * scope serves react from the process, and the container renders. The
 * mechanism pin makes the empty-scope race unrepresentable: the generation
 * instance is born with the provisioned map, and the comparator's process
 * truth is that same record. (The literal inverse — a compose instance with
 * no shared map, single consumer — does not reproduce the named negotiation
 * error on this dist: the container's own share registration resolves the
 * process module, so the strictVersion throw needs a scope the consumer
 * cannot self-satisfy; the negotiation signature is pinned at the comparator
 * level by shared-singleton-skew.test.ts.)
 */

const workspaceRoot = path.resolve(import.meta.dirname, "../../..");

const NONCE = "bm9uY2UtcHJvdmlzaW9u";

describe("compose provision-at-creation — the consumer container loads first and renders (#1590)", () => {
  let config: RuntimeConfig;
  let server: StaticDistServer;

  const renderThrough = async (routerModule: RouterModule): Promise<string> => {
    const runtimeConfig = buildTestClientRuntimeConfig(config);
    const params: Parameters<typeof routerModule.renderToStream>[1] = {
      runtimeConfig,
      apiClient: createTestApiClient({}),
      authClient: createMockAuthClient(),
      session: null,
      cspNonce: NONCE,
    };
    const result = await routerModule.renderToStream(new Request("http://localhost/login"), params);
    return consumeStream(result.stream);
  };

  beforeAll(async () => {
    config = await loadTestRuntimeConfig();
    ensureUiServerDistBuild();
    server = await startStaticDistServer(path.join(workspaceRoot, "ui", "dist"));
  });

  afterAll(async () => {
    await Promise.allSettled([server?.stop()]);
  });

  it("the first load through a fresh compose generation is the consumer container — and it renders", async () => {
    const entry = `${server.baseUrl}/ssr/mf-manifest.json`;
    const runtime = await buildCompositionRuntime();

    const session = Effect.runSync(runtime.ensureSession([{ name: "ui", entry }]));
    expect(session.generation).toBe(1);

    const mod = await session.mf.loadRemote<{ default: RouterModule }>("ui/Router", {
      from: "build",
    });
    if (!mod) {
      throw new Error("the consumer container's Router module did not load");
    }
    const routerModule = mod.default;
    expect(routerModule).toBeDefined();

    const html = await renderThrough(routerModule);
    expect(html.length).toBeGreaterThan(0);
    expect(html).toContain("window.__CSP_NONCE__");
    expect(html).not.toContain("Cannot read properties of null");
  });

  it("the fresh generation's instance carries the provisioned shared map at creation — provision precedes every container init", async () => {
    const entry = `${server.baseUrl}/ssr/mf-manifest.json`;
    const runtime = await buildCompositionRuntime();

    const session = Effect.runSync(runtime.ensureSession([{ name: "ui", entry }]));
    const shared = (session.mf as never as { options: { shared: Record<string, unknown> } }).options
      .shared;

    expect(Object.keys(shared).length).toBeGreaterThan(0);
    expect(Object.keys(runtime.providedVersions).sort()).toEqual([...UI_NAMES].sort());
  });
});
