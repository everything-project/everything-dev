import { Effect, Layer } from "effect";
import { IntegritySpine } from "every-plugin/remote-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompositionRuntime, CompositionRuntimeLive } from "../../src/services/federation/instance";
import { makeSsrSpine } from "../../src/services/federation/shared";

interface FakeRemote {
  name: string;
  entry: string;
  alias: string;
}

class FakeInstance {
  name: string;
  options: { remotes: FakeRemote[] };
  removed: string[] = [];
  remoteHandler = {
    removeRemote: (remote: FakeRemote): void => {
      this.removed.push(remote.name);
    },
  };
  constructor(name: string, remotes: FakeRemote[]) {
    this.name = name;
    this.options = { remotes: [...remotes] };
  }
  registerRemotes(remotes: FakeRemote[], forceOptions?: { force?: boolean }): void {
    if (forceOptions?.force) {
      for (const remote of remotes) {
        this.remoteHandler.removeRemote(remote);
      }
    }
    this.options.remotes.push(...remotes);
  }
}

const createdInstances: FakeInstance[] = [];

vi.mock("@module-federation/enhanced/runtime", () => ({
  createInstance: (input: { name: string; remotes: FakeRemote[] }) => {
    const instance = new FakeInstance(input.name, input.remotes);
    createdInstances.push(instance);
    return instance;
  },
}));

const build = (): Promise<{
  ensureSession: (typeof CompositionRuntime)["Service"]["ensureSession"];
}> =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* CompositionRuntime;
    }).pipe(
      Effect.provide(CompositionRuntimeLive),
      Effect.provide(Layer.succeed(IntegritySpine, makeSsrSpine())),
    ),
  );

const namesOf = (instance: FakeInstance): string[] => instance.options.remotes.map((r) => r.name);

describe("CompositionRuntime.ensureSession — lineage retirement (#973)", () => {
  afterEach(() => {
    createdInstances.length = 0;
  });

  it("a request-side omission keeps the remote registered — per-tenant override, same generation", async () => {
    const runtime = await build();
    const first = Effect.runSync(
      runtime.ensureSession(
        [
          { name: "core-ui", entry: "http://core/1" },
          { name: "votes", entry: "http://votes/1" },
        ],
        new Set(["core-ui", "votes"]),
      ),
    );
    const second = Effect.runSync(
      runtime.ensureSession(
        [{ name: "core-ui", entry: "http://core/1" }],
        new Set(["core-ui", "votes"]),
      ),
    );

    expect(second.generation).toBe(first.generation);
    expect(namesOf(createdInstances.at(-1)!)).toEqual(["core-ui", "votes"]);
    expect(createdInstances.at(-1)!.removed).toEqual([]);
  });

  it("a lineage-declared drop retires the generation and purges its containers", async () => {
    const runtime = await build();
    const first = Effect.runSync(
      runtime.ensureSession(
        [
          { name: "core-ui", entry: "http://core/1" },
          { name: "votes", entry: "http://votes/1" },
        ],
        new Set(["core-ui", "votes"]),
      ),
    );
    const second = Effect.runSync(
      runtime.ensureSession([{ name: "core-ui", entry: "http://core/1" }], new Set(["core-ui"])),
    );

    expect(second.generation).toBe(first.generation + 1);
    expect(second.mf).not.toBe(first.mf);
    expect(namesOf(createdInstances.at(-1)!)).toEqual(["core-ui"]);
    // The flip purges the whole retiring generation's containers — any
    // container surviving through MF's process-global slots stays initialized
    // against the retired share scope, and the fresh generation's tree then
    // mixes module copies (#1884). Same contract as the entry-change flip.
    expect(createdInstances.at(-2)!.removed.sort()).toEqual(["core-ui", "votes"]);
  });

  it("an entry change and a declared drop retire together in one flip", async () => {
    const runtime = await build();
    const first = Effect.runSync(
      runtime.ensureSession(
        [
          { name: "core-ui", entry: "http://core/1" },
          { name: "votes", entry: "http://votes/1" },
        ],
        new Set(["core-ui", "votes"]),
      ),
    );
    const second = Effect.runSync(
      runtime.ensureSession([{ name: "core-ui", entry: "http://core/2" }], new Set(["core-ui"])),
    );

    expect(second.generation).toBe(first.generation + 1);
    expect(namesOf(createdInstances.at(-1)!)).toEqual(["core-ui"]);
    expect(createdInstances.at(-1)!.options.remotes[0]).toEqual({
      name: "core-ui",
      entry: "http://core/2",
      alias: "core-ui",
    });
    expect(createdInstances.at(-2)!.removed.sort()).toEqual(["core-ui", "votes"]);
  });

  it("without the declared signal nothing ever removes", async () => {
    const runtime = await build();
    Effect.runSync(
      runtime.ensureSession([
        { name: "core-ui", entry: "http://core/1" },
        { name: "votes", entry: "http://votes/1" },
      ]),
    );
    const after = Effect.runSync(
      runtime.ensureSession([{ name: "core-ui", entry: "http://core/1" }]),
    );

    expect(createdInstances).toHaveLength(1);
    expect(after.generation).toBe(1);
    expect(namesOf(createdInstances[0]!)).toEqual(["core-ui", "votes"]);
  });
});
