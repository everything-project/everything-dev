import { type PersistedState, State, type StateService, StateStoreError } from "alchemy/State";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { Context, Effect, Layer, ManagedRuntime, Redacted } from "effect";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type Database, DatabaseLive, DatabaseTag } from "../src/db/layer";
import { alchemyState } from "../src/db/schema";
import {
  makePostgresStateStore,
  PostgresStateLayer,
  postgresStateLayer,
} from "../src/lib/alchemy-state-store";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

type Store = StateService;

const database = (pluginId: string) => {
  const runtime = ManagedRuntime.make(
    DatabaseLive({
      pluginId,
      secrets: { API_DATABASE_URL: "pglite::memory:" },
    }).pipe(Layer.orDie),
  );
  return {
    get: async (): Promise<Database> =>
      runtime.runPromise(
        Effect.gen(function* () {
          return yield* DatabaseTag;
        }),
      ),
    dispose: () => runtime.dispose(),
  };
};

const resource = (fqn: string, overrides: Record<string, unknown> = {}): PersistedState =>
  ({
    resourceType: "alchemy.run/fly/Machine",
    namespace: undefined,
    fqn,
    logicalId: fqn.split("/").at(-1) ?? fqn,
    instanceId: "instance-1",
    providerVersion: 1,
    status: "created",
    downstream: [],
    bindings: [],
    props: {},
    attr: { url: "https://stage.example" },
    ...overrides,
  }) as unknown as PersistedState;

describe("the postgres alchemy state store", () => {
  const first = database("alchemy-state-test");
  const second = database("alchemy-state-test-sealed");
  const previousPassphrase = process.env.ALCHEMY_STATE_PASSPHRASE;

  afterAll(async () => {
    await first.dispose();
    await second.dispose();
    if (previousPassphrase === undefined) delete process.env.ALCHEMY_STATE_PASSPHRASE;
    else process.env.ALCHEMY_STATE_PASSPHRASE = previousPassphrase;
  });

  const storeOf = async (entry: ReturnType<typeof database>): Promise<Store> =>
    Effect.runPromise(makePostgresStateStore(await entry.get()));

  describe("round trips", () => {
    it("sets, gets and deletes a resource by its fqn", async () => {
      const store = await storeOf(first);
      const fqn = "Fly/Machine/web";
      const value = resource(fqn);
      const set = await Effect.runPromise(
        store.set({ stack: "BosStages", stage: "staging", fqn, value }),
      );
      expect(set).toEqual(value);

      const got = await Effect.runPromise(store.get({ stack: "BosStages", stage: "staging", fqn }));
      expect(got).toEqual(value);

      await Effect.runPromise(store.delete({ stack: "BosStages", stage: "staging", fqn }));
      const gone = await Effect.runPromise(
        store.get({ stack: "BosStages", stage: "staging", fqn }),
      );
      expect(gone).toBeUndefined();
    });

    it("returns undefined for a stage the store has never seen", async () => {
      const store = await storeOf(first);
      const got = await Effect.runPromise(
        store.get({ stack: "BosStages", stage: "never-deployed", fqn: "Fly/Machine/web" }),
      );
      expect(got).toBeUndefined();
    });

    it("lists resource fqns without the output bookkeeping key", async () => {
      const store = await storeOf(first);
      await Effect.runPromise(
        store.setOutput({ stack: "BosStages", stage: "staging", value: { url: "https://x" } }),
      );
      await Effect.runPromise(
        store.set({
          stack: "BosStages",
          stage: "staging",
          fqn: "Fly/App/app",
          value: resource("Fly/App/app"),
        }),
      );
      await Effect.runPromise(
        store.set({
          stack: "BosStages",
          stage: "staging",
          fqn: "Fly/Machine/machine",
          value: resource("Fly/Machine/machine"),
        }),
      );

      const fqns = await Effect.runPromise(store.list({ stack: "BosStages", stage: "staging" }));
      expect(fqns).toEqual(["Fly/App/app", "Fly/Machine/machine"]);

      const output = await Effect.runPromise(
        store.getOutput({ stack: "BosStages", stage: "staging" }),
      );
      expect(output).toEqual({ url: "https://x" });
    });

    it("names the stacks and stages it holds", async () => {
      const store = await storeOf(first);
      await Effect.runPromise(
        store.set({ stack: "BosStages", stage: "staging", fqn: "A/a", value: resource("A/a") }),
      );
      await Effect.runPromise(
        store.set({ stack: "BosStages", stage: "production", fqn: "A/a", value: resource("A/a") }),
      );

      expect(await Effect.runPromise(store.listStacks())).toContain("BosStages");
      const stages = await Effect.runPromise(store.listStages("BosStages"));
      expect(stages).toContain("staging");
      expect(stages).toContain("production");
    });

    it("picks out the resources in replacement cleanup", async () => {
      const store = await storeOf(first);
      await Effect.runPromise(
        store.set({
          stack: "BosStages",
          stage: "production",
          fqn: "Fly/Machine/old",
          value: resource("Fly/Machine/old", { status: "replaced" }),
        }),
      );
      await Effect.runPromise(
        store.set({
          stack: "BosStages",
          stage: "production",
          fqn: "Fly/Machine/new",
          value: resource("Fly/Machine/new"),
        }),
      );

      const replaced = await Effect.runPromise(
        store.getReplacedResources({ stack: "BosStages", stage: "production" }),
      );
      expect(replaced.map((row) => row.fqn)).toEqual(["Fly/Machine/old"]);
    });

    it("deletes a whole stage and leaves the others", async () => {
      const store = await storeOf(first);
      await Effect.runPromise(
        store.set({ stack: "BosStages", stage: "scratch", fqn: "A/a", value: resource("A/a") }),
      );
      await Effect.runPromise(
        store.set({ stack: "BosStages", stage: "staging", fqn: "A/a", value: resource("A/a") }),
      );

      await Effect.runPromise(store.deleteStack({ stack: "BosStages", stage: "scratch" }));
      expect(await Effect.runPromise(store.listStages("BosStages"))).not.toContain("scratch");
      expect(await Effect.runPromise(store.listStages("BosStages"))).toContain("staging");
    });

    it("reports the wire version the runtime expects", async () => {
      const store = await storeOf(first);
      const version = await Effect.runPromise(store.getVersion());
      expect(version).toBeGreaterThan(0);
    });
  });

  describe("secrets", () => {
    it("seals secret values when an encryption layer is provided; a plain store cannot read them", async () => {
      const db = await second.get();
      const sealedLayer = postgresStateLayer(
        db,
        passphraseEncryption({ passphrase: Redacted.make("the-state-passphrase") }).pipe(
          Layer.orDie,
        ),
      );
      const storeEffect = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(sealedLayer);
            return Context.get(context, State);
          }),
        ),
      );
      const sealed: Store = await Effect.runPromise(storeEffect);
      const plain: Store = await Effect.runPromise(makePostgresStateStore(db));

      const fqn = "Fly/Secret/token";
      // `__redacted__` is how a secret value rides in state; the codec seals
      // exactly these.
      const value = resource(fqn, { attr: { token: { __redacted__: "s3cr3t" } } });
      await Effect.runPromise(sealed.set({ stack: "BosStages", stage: "staging", fqn, value }));

      const opened = await Effect.runPromise(
        sealed.get({ stack: "BosStages", stage: "staging", fqn }),
      );
      // A sealed secret never reads back its value — the redacted payload
      // opens to a placeholder, and the row at rest holds ciphertext.
      const token = (opened as { attr?: { token?: unknown } }).attr?.token;
      expect(JSON.stringify(token)).not.toContain("s3cr3t");

      const rows = await db.select().from(alchemyState).limit(25);
      const row = rows.find((candidate: { key: string }) => candidate.key.includes("token"));
      expect(row).toBeDefined();
      expect(JSON.stringify(row?.value)).not.toContain("s3cr3t");
      expect(JSON.stringify(row?.value)).toContain("__sealed__");

      const refused = await Effect.runPromise(
        plain.get({ stack: "BosStages", stage: "staging", fqn }),
      ).then(
        () => "decoded",
        (error: unknown) => (error instanceof StateStoreError ? "refused" : "decoded"),
      );
      expect(refused).toBe("refused");
    });
  });

  describe("the shared layer", () => {
    it("serves the store from the api database", async () => {
      const runtime = ManagedRuntime.make(
        Layer.provide(
          PostgresStateLayer,
          DatabaseLive({
            pluginId: "alchemy-state-test-layer",
            secrets: { API_DATABASE_URL: "pglite::memory:" },
          }).pipe(Layer.orDie),
        ),
      );
      try {
        const storeEffect = await runtime.runPromise(
          Effect.gen(function* () {
            return yield* State;
          }),
        );
        const store: Store = await Effect.runPromise(storeEffect);
        await Effect.runPromise(
          store.set({
            stack: "BosStages",
            stage: "layer-check",
            fqn: "A/a",
            value: resource("A/a"),
          }),
        );
        const got = await Effect.runPromise(
          store.get({ stack: "BosStages", stage: "layer-check", fqn: "A/a" }),
        );
        expect(got).toBeDefined();
      } finally {
        await runtime.dispose();
      }
    });
  });
});
