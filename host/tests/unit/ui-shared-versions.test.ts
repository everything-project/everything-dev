import { Effect, Layer } from "effect";
import { IntegritySpine } from "every-plugin/remote-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompositionRuntime } from "../../src/services/federation/instance";
import { makeSsrSpine } from "../../src/services/federation/shared";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const build = async (): Promise<InstanceType<typeof CompositionRuntime>> =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* CompositionRuntime;
    }).pipe(
      Effect.provide(CompositionRuntime.layer),
      Effect.provide(Layer.succeed(IntegritySpine, makeSsrSpine())),
    ),
  ) as never;

const UI_NAMES = [
  "react",
  "react-dom",
  "@orpc/client",
  "@orpc/contract",
  "@tanstack/react-query",
  "@tanstack/react-router",
  "@lingui/core",
  "@lingui/react",
];

describe("CompositionRuntime.providedVersions — the comparator's process truth", () => {
  it("prefers the host build's stamped record — a served bundle cannot resolve from its own location", async () => {
    vi.stubGlobal(
      "__BOS_UI_SHARED_VERSIONS__",
      Object.fromEntries(UI_NAMES.map((name) => [name, "19.9.9-stamp"])),
    );
    const runtime = await build();
    expect(runtime.providedVersions.react).toBe("19.9.9-stamp");
    expect(runtime.providedVersions["@lingui/core"]).toBe("19.9.9-stamp");
  });

  it("dev from source: the provision record is the process's own resolved copies", async () => {
    const runtime = await build();
    expect(runtime.providedVersions.react).toMatch(/^\d+\.\d+/);
    expect(Object.keys(runtime.providedVersions).sort()).toEqual([...UI_NAMES].sort());
  });
});
