import path from "node:path";
import { Effect, Layer } from "effect";
import { IntegritySpine } from "every-plugin/remote-runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterModule, RuntimeConfig } from "@/types";
import { CompositionRuntime } from "../../src/services/federation/instance";
import { makeSsrSpine } from "../../src/services/federation/shared";
import { createTestApiClient } from "../helpers/api-client";
import { ensureUiServerDistBuild } from "../helpers/bundled-ssr-module";
import {
  buildTestClientRuntimeConfig,
  createMockAuthClient,
  loadTestRuntimeConfig,
} from "../helpers/runtime-config";
import { type StaticDistServer, startStaticDistServer } from "../helpers/static-dist-server";

/**
 * Ground truth 9 (plan 124) — the generation-swap global-slot purge: a
 * retired generation's initialized container lives in MF's process-global
 * registry keyed by entryGlobalName, and `loadEntryNode`'s reuse-first check
 * reads that slot BEFORE any fetch, with no URL comparison. A swap that only
 * dropped the old instance's reference would let the retired container
 * shadow the new generation's verified load — the fetch hook would never
 * fire for the new entry and the pin would never be checked. The compose
 * runtime's retirement purges those slots (`purgeInstanceRemotes`, the
 * public `force: true` path), so the next generation's load executes fresh,
 * hook-verified bytes. This pins the regression: after an entry swap, the
 * new generation's Router module is NOT the retired container's exports and
 * the hook served the new generation's bytes.
 */

const workspaceRoot = path.resolve(import.meta.dirname, "../../..");

async function consumeStream(stream: ReadableStream): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let html = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    html += decoder.decode(value, { stream: true });
  }
  html += decoder.decode();
  return html;
}

const NONCE_A = "bm9uY2UtYS0tLS0t";
const NONCE_B = "bm9uY2UtYi0tLS0t";

describe("generation swap purges the global container slots — the retired generation cannot shadow the new one (ground truth 9)", () => {
  let config: RuntimeConfig;
  let serverA: StaticDistServer;
  let serverB: StaticDistServer;
  const hookUrls: string[] = [];

  const renderThrough = async (
    routerModule: RouterModule,
    nonce: string,
    assetsBase: string,
  ): Promise<string> => {
    const base = buildTestClientRuntimeConfig(config);
    const runtimeConfig = {
      ...base,
      assetsUrl: assetsBase,
      ui: { ...base.ui, url: assetsBase },
    };
    const result = await routerModule.renderToStream(new Request("http://localhost/login"), {
      runtimeConfig,
      apiClient: createTestApiClient({}),
      authClient: createMockAuthClient(),
      session: null,
      cspNonce: nonce,
    } as Parameters<typeof routerModule.renderToStream>[1]);
    return consumeStream(result.stream);
  };

  beforeAll(async () => {
    config = await loadTestRuntimeConfig();
    ensureUiServerDistBuild();
    const distDir = path.join(workspaceRoot, "ui", "dist");
    serverA = await startStaticDistServer(distDir);
    serverB = await startStaticDistServer(distDir);
  });

  afterAll(async () => {
    await Promise.allSettled([serverA?.stop(), serverB?.stop()]);
  });

  it("after an entry swap the new generation's load is fresh, hook-verified bytes — not the retired container", async () => {
    const entryA = `${serverA.baseUrl}/ssr/mf-manifest.json`;
    const entryB = `${serverB.baseUrl}/ssr/mf-manifest.json`;

    const innerSpine = makeSsrSpine();
    const countingSpine: IntegritySpine["Service"] = {
      ...innerSpine,
      hookHandler: (url, init) => {
        hookUrls.push(String(url));
        return innerSpine.hookHandler(url, init);
      },
    };

    const runtime = (await Effect.runPromise(
      Effect.gen(function* () {
        return yield* CompositionRuntime;
      }).pipe(
        Effect.provide(CompositionRuntime.layer),
        Effect.provide(Layer.succeed(IntegritySpine, countingSpine)),
      ),
    )) as never as InstanceType<typeof CompositionRuntime>;

    const sessionA = runtime.ensureRemotes([{ name: "ui", entry: entryA }]);
    const modA = await (
      sessionA.mf as never as {
        loadRemote: (id: string, o: object) => Promise<{ default: unknown }>;
      }
    ).loadRemote("ui/Router", { from: "build" });
    const routerModuleA = modA.default as RouterModule;
    const htmlA = await renderThrough(routerModuleA, NONCE_A, serverA.baseUrl);
    expect(htmlA).toContain("window.__CSP_NONCE__");

    const hookCountBeforeSwap = hookUrls.length;
    expect(
      hookUrls.some((url) => url.startsWith(serverA.baseUrl)),
      "generation 1's entry fetch rode the verified-fetch hook",
    ).toBe(true);

    const sessionB = runtime.ensureRemotes([{ name: "ui", entry: entryB }]);
    expect(sessionB.generation).toBe(sessionA.generation + 1);

    const modB = await (
      sessionB.mf as never as {
        loadRemote: (id: string, o: object) => Promise<{ default: unknown }>;
      }
    ).loadRemote("ui/Router", { from: "build" });
    const routerModuleB = modB.default as RouterModule;

    expect(
      routerModuleB,
      "the retired generation's container shadowed the new generation's load — the purge did not clear the global slot",
    ).not.toBe(routerModuleA);

    const hookUrlsAfterSwap = hookUrls.slice(hookCountBeforeSwap);
    expect(
      hookUrlsAfterSwap.some((url) => url.startsWith(serverB.baseUrl)),
      "generation 2's entry fetch rode the verified-fetch hook — the retired container did not satisfy it from the global slot",
    ).toBe(true);

    const htmlB = await renderThrough(routerModuleB, NONCE_B, serverB.baseUrl);
    expect(htmlB).toContain("window.__CSP_NONCE__");
    expect(
      hookUrlsAfterSwap.every((url) => !url.startsWith(serverA.baseUrl)),
      "generation 2 fetched nothing from the retired generation's origin",
    ).toBe(true);
  });
});
