import { createHash } from "node:crypto";
import { oc } from "@orpc/contract";
import { implement } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { Effect, type Layer } from "effect";
import { describe, expect, it } from "vitest";
import "@orpc/openapi/extensions/route";
import { z } from "zod";
import { contractJsonOf } from "../../src/contract-json";
import {
  type ComposeError,
  compose,
  type ModuleTag,
  nodeSpawn,
  program,
  type RegistryLedger,
  type RegistryPort,
  tagFor,
  wire,
} from "../../src/standalone/index";
import { serveFixture } from "./fixtures/standalone-fixture-server";

const fixtureContract = oc.router({
  ping: oc.route({ method: "GET", path: "/ping" }).output(z.object({ ok: z.literal(true) })),
  get: oc
    .route({ method: "GET", path: "/values/{key}" })
    .input(z.object({ key: z.string() }))
    .output(z.object({ key: z.string(), value: z.string() }))
    .errors({ KEY_NOT_FOUND: { status: 404, message: "No such key" } }),
});

const { json: CONTRACT_JSON, hash: CONTRACT_HASH } = contractJsonOf(fixtureContract);

interface FixtureService {
  ping(): Effect.Effect<{ ok: true }, never>;
  get(input: {
    key: string;
  }): Effect.Effect<{ key: string; value: string }, { _tag: "KEY_NOT_FOUND"; message?: string }>;
}

const Fixture = tagFor<FixtureService>("acme/fixture/Fixture");

const sha256 = (bytes: string): string => createHash("sha256").update(bytes).digest("hex");

const fixtureRecord = (hostedUrl: string | undefined) => ({
  schemaVersion: 1 as const,
  version: "1.0.0",
  description: "demo",
  contractHash: CONTRACT_HASH,
  provides: { tagIds: ["acme/fixture/Fixture"] },
  requires: [],
  compat: { effect: "^4.1.0", orpc: "^2.0.0-beta" },
  placement: hostedUrl ? { hostedUrl } : {},
  program: hostedUrl ? undefined : { entry: "tests/unit/fixtures/standalone-fixture-main.mjs" },
});

type FixtureRecord = ReturnType<typeof fixtureRecord>;

const memoryRegistry = (record: FixtureRecord): RegistryPort => {
  const bytes = JSON.stringify(record, null, 2);
  const ledger: RegistryLedger = {
    schemaVersion: 1,
    latest: "1.0.0",
    records: { "1.0.0": sha256(bytes) },
  };
  return {
    ledger: () => Effect.succeed(ledger),
    recordBytes: (_account: string, _name: string, version: string) =>
      Effect.succeed(version === "1.0.0" ? bytes : null),
  };
};

const tamperedRegistry = (record: FixtureRecord): RegistryPort => {
  const bytes = JSON.stringify(record, null, 2);
  const ledger: RegistryLedger = {
    schemaVersion: 1,
    latest: "1.0.0",
    records: { "1.0.0": sha256(bytes) },
  };
  const tampered = JSON.stringify({ ...record, version: "9.9.9-tampered" }, null, 2);
  return {
    ledger: () => Effect.succeed(ledger),
    recordBytes: () => Effect.succeed(tampered),
  };
};

const composeErrorOf = async (layer: Layer.Layer<any, ComposeError>): Promise<ComposeError> =>
  Effect.runPromise(
    Effect.provide(Effect.die("compose should have failed"), layer).pipe(
      Effect.catch((e: ComposeError) => Effect.succeed(e)),
    ),
  );

const fixtureHandler = () => {
  const builder = implement(fixtureContract);
  return new RPCHandler({
    ping: builder.ping.handler(() => ({ ok: true })),
    get: builder.get.handler(({ input, errors }) => {
      if (input.key !== "known") {
        throw errors.KEY_NOT_FOUND({ message: `no key ${input.key}` });
      }
      return { key: input.key, value: "fixture" };
    }),
  });
};

describe("every-plugin/standalone compose", () => {
  it("a bare tag composes from the record and the calls come back typed, errors caught by tag", async () => {
    const server = await serveFixture({ contractJson: CONTRACT_JSON, handler: fixtureHandler() });
    try {
      const layer = compose({
        registry: memoryRegistry(fixtureRecord(server.url)),
        modules: { fixture: Fixture },
      });
      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const fixture = yield* Fixture;
          const ping = yield* fixture.ping();
          const read = yield* fixture
            .get({ key: "missing" })
            .pipe(
              Effect.catchTag("KEY_NOT_FOUND", (e) =>
                Effect.succeed(`caught:${e._tag}:${e.message}`),
              ),
            );
          return { ping, read };
        }).pipe(Effect.provide(layer)),
      );
      expect(outcome.ping).toEqual({ ok: true });
      expect(outcome.read).toBe("caught:KEY_NOT_FOUND:no key missing");
    } finally {
      await server.close();
    }
  });

  it("a tampered record refuses at layer build with RegistryUntrusted — before any call", async () => {
    const server = await serveFixture({ contractJson: CONTRACT_JSON, handler: fixtureHandler() });
    try {
      const error = await composeErrorOf(
        compose({
          registry: tamperedRegistry(fixtureRecord(server.url)),
          modules: { fixture: wire(Fixture) },
        }),
      );
      expect(error._tag).toBe("RegistryUntrusted");
      if (error._tag === "RegistryUntrusted") {
        expect(error.reason).toContain("digest mismatch");
      }
    } finally {
      await server.close();
    }
  });

  it("compat skew refuses, naming the dependency — effect and orpc both gated", async () => {
    const server = await serveFixture({ contractJson: CONTRACT_JSON, handler: fixtureHandler() });
    try {
      const effectError = await composeErrorOf(
        compose({
          registry: memoryRegistry({
            ...fixtureRecord(server.url),
            compat: { effect: "^9.0.0", orpc: "^2.0.0-beta" },
          }),
          modules: { fixture: wire(Fixture) },
        }),
      );
      expect(effectError._tag).toBe("CompatRefused");
      if (effectError._tag === "CompatRefused") {
        expect(effectError.dependency).toBe("effect");
      }

      const orpcError = await composeErrorOf(
        compose({
          registry: memoryRegistry({
            ...fixtureRecord(server.url),
            compat: { effect: "^4.1.0", orpc: "^9.0.0" },
          }),
          modules: { fixture: wire(Fixture) },
        }),
      );
      expect(orpcError._tag).toBe("CompatRefused");
      if (orpcError._tag === "CompatRefused") {
        expect(orpcError.dependency).toBe("@orpc/contract");
      }
    } finally {
      await server.close();
    }
  });

  it("a host serving a different contract refuses at connect with ContractMismatch", async () => {
    const server = await serveFixture({
      contractJson: JSON.stringify({ procedures: { ping: { output: [] } } }),
      handler: fixtureHandler(),
    });
    try {
      const error = await composeErrorOf(
        compose({
          registry: memoryRegistry(fixtureRecord(server.url)),
          modules: { fixture: wire(Fixture) },
        }),
      );
      expect(error._tag).toBe("ContractMismatch");
    } finally {
      await server.close();
    }
  });

  it("the program tier spawns via the port, announces its URL, serves typed calls, and dies with the boot scope", async () => {
    let killed = false;
    const trackingSpawn = {
      spawn: (main: string, env: Readonly<Record<string, string>>) => {
        const handle = nodeSpawn.spawn(main, env);
        return {
          url: handle.url,
          kill: async () => {
            killed = true;
            await handle.kill();
          },
        };
      },
    };

    const layer = compose({
      registry: memoryRegistry(fixtureRecord(undefined)),
      spawn: trackingSpawn,
      modules: { fixture: program(Fixture) },
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* Fixture;
          const ping = yield* fixture.ping();
          expect(ping).toEqual({ ok: true });
          yield* Effect.sleep(100);
        }).pipe(Effect.provide(layer)),
      ),
    );
    expect(killed).toBe(true);
  });

  it("no registry resolvable is a typed ConfigInvalid at build", async () => {
    const previous = process.env.EVERY_REGISTRY_URL;
    delete process.env.EVERY_REGISTRY_URL;
    try {
      const layer: Layer.Layer<ModuleTag<FixtureService>, ComposeError> = compose({
        modules: { fixture: wire(Fixture) },
      });
      const error = await composeErrorOf(layer);
      expect(error._tag).toBe("ConfigInvalid");
    } finally {
      if (previous !== undefined) process.env.EVERY_REGISTRY_URL = previous;
    }
  });
});
