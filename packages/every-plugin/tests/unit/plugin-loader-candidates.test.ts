import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import { ModuleFederationError, RemoteCandidatesExhausted } from "../../src/runtime/errors";
import { ModuleFederationService } from "../../src/runtime/services/module-federation.service";
import {
  PluginLoaderService,
  PluginLoaderServiceDefault,
  PluginMapTag,
  PluginRegistryTag,
  RegistryServiceDefault,
} from "../../src/runtime/services/plugin-loader.service";
import {
  SecretsConfigTag,
  SecretsServiceDefault,
} from "../../src/runtime/services/secrets.service";

class LoadedFromEntry {}

function loadWith(remote: string, loadable: (url: string) => boolean) {
  const calls: string[] = [];
  const federation = Layer.succeed(ModuleFederationService, {
    registerRemote: (_pluginId, remoteRef) =>
      Effect.sync(() => void calls.push(`register ${remoteRef.url}`)),
    unregisterRemote: (_pluginId, url) => Effect.sync(() => void calls.push(`unregister ${url}`)),
    loadRemoteConstructor: (pluginId, url) =>
      loadable(url)
        ? Effect.succeed(LoadedFromEntry as never)
        : Effect.fail(new ModuleFederationError({ pluginId, remoteUrl: url })),
  });
  const layer = PluginLoaderServiceDefault.pipe(
    Layer.provide(RegistryServiceDefault),
    Layer.provide(SecretsServiceDefault),
    Layer.provide(federation),
    Layer.provide(Layer.succeed(PluginRegistryTag, { demo: { remote } } as never)),
    Layer.provide(Layer.succeed(PluginMapTag, {})),
    Layer.provide(Layer.succeed(SecretsConfigTag, {})),
  );
  const result = Effect.runPromise(
    Effect.gen(function* () {
      const loader = yield* PluginLoaderService;
      return yield* loader.loadPlugin("demo");
    }).pipe(Effect.provide(layer)),
  );
  return { result, calls };
}

const base = "https://cdn.example/bundles/alice.near/app.example/demo";

describe("loadPlugin remote candidates", () => {
  it("falls back from a bare URL's manifest to remoteEntry.js, unregistering the failed attempt", async () => {
    const { result, calls } = loadWith(base, (url) => url.endsWith("/remoteEntry.js"));

    await expect(result).resolves.toMatchObject({ ctor: LoadedFromEntry });
    expect(calls).toEqual([
      `register ${base}/mf-manifest.json`,
      `unregister ${base}/mf-manifest.json`,
      `register ${base}/remoteEntry.js`,
    ]);
  });

  it("surfaces every failed candidate as the cause when nothing loads", async () => {
    const { result, calls } = loadWith(base, () => false);

    const error = await result.catch((e: unknown) => e);
    expect(calls).toEqual([
      `register ${base}/mf-manifest.json`,
      `unregister ${base}/mf-manifest.json`,
      `register ${base}/remoteEntry.js`,
    ]);
    expect(error).toMatchObject({ _tag: "PluginRuntimeError", operation: "load-remote" });
    const cause = (error as { cause: unknown }).cause;
    expect(cause).toBeInstanceOf(RemoteCandidatesExhausted);
    expect((cause as RemoteCandidatesExhausted).causes).toHaveLength(2);
    expect((cause as RemoteCandidatesExhausted).cause).toBe(
      (cause as RemoteCandidatesExhausted).causes[1],
    );
  });

  it("tries a named mf-manifest.json alone", async () => {
    const { result, calls } = loadWith(`${base}/mf-manifest.json`, () => false);

    await expect(result).rejects.toThrow();
    expect(calls).toEqual([`register ${base}/mf-manifest.json`]);
  });
});
