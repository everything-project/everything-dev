import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Layer, Schema } from "effect";
import { stableStringify } from "every-plugin/version-manifest";
import { describe, expect, it } from "vitest";
import { SignerService } from "../../src/services/auth/signer";
import {
  lockfileOf,
  type TypeLockPin,
  writeLockfileSync,
} from "../../src/services/lockfile/schema";
import {
  RegistryClient,
  type RegistryClientShape,
  RegistryError,
  type RegistryHistoryEntry,
} from "../../src/services/registry/client";
import { compositionRefOf, keyPathOf, type RegistryKey } from "../../src/services/registry/keys";
import { TYPES_DIR, writeTypeArtifacts } from "../../src/services/schema-artifacts/gen";
import {
  classifyDeclaredTypes,
  localTypeSources,
  pinDeclaredTypes,
  typeBindingsOf,
} from "../../src/services/schema-artifacts/pins";
import {
  entriesOf,
  planTypePublish,
  submitTypeWrites,
  type TypePublishError,
  type TypeWrite,
} from "../../src/services/schema-artifacts/publish";
import {
  type TypeRecord,
  typeRecordIntegrity,
  typeRecords,
} from "../../src/services/schema-artifacts/record";
import {
  type ResolveTypeInput,
  readPinnedType,
  resolveType,
  type TypeResolutionError,
  typeTagOf,
} from "../../src/services/schema-artifacts/resolve";

const ACCOUNT = "dev.everything.near";
const GATEWAY = "everything.dev";
const ID = `${GATEWAY}/profile@1`;
const ref = compositionRefOf({ accountId: ACCOUNT, gatewayId: GATEWAY });
const BINDINGS = [{ account: ACCOUNT, gateway: GATEWAY }];

const profile = (fields: Schema.Struct.Fields, minor: number): TypeRecord =>
  typeRecords(Schema.Struct(fields).annotate({ identifier: ID }), minor).get(ID) as TypeRecord;

const V0 = { name: Schema.String };
const V1 = { ...V0, bio: Schema.optionalKey(Schema.String) };
const V2 = { ...V1, links: Schema.optionalKey(Schema.Array(Schema.String)) };

type Store = Map<string, Array<RegistryHistoryEntry>>;

function fakeRegistry() {
  const store: Store = new Map();
  let height = 100;
  const write = (key: RegistryKey, value: unknown) => writePath(keyPathOf(key), value);
  const writePath = (path: string, value: unknown) => {
    const entries = store.get(path) ?? [];
    height += 1;
    entries.unshift({ blockHeight: height, blockTimestampNs: "0", value });
    store.set(path, entries);
    return height;
  };
  const publish = (record: TypeRecord, tag = typeTagOf(record)) => {
    write(
      { kind: "typeRecord", ref, name: "profile", major: 1, minor: record.minor },
      JSON.parse(stableStringify(record)),
    );
    write({ kind: "typeTag", ref, name: "profile", major: 1 }, tag);
  };
  let tagReadFails = false;
  const client = {
    read: async <T>(key: RegistryKey) => {
      if (tagReadFails) throw new RegistryError({ key: keyPathOf(key), kind: "unreachable" });
      const latest = store.get(keyPathOf(key))?.[0];
      if (latest === undefined) throw new RegistryError({ key: keyPathOf(key), kind: "absent" });
      return latest.value as T;
    },
    history: async (key: RegistryKey) => store.get(keyPathOf(key)) ?? [],
  } as unknown as RegistryClientShape;
  const layer = Layer.succeed(RegistryClient, RegistryClient.of(client));
  return {
    write,
    publish,
    apply: (writes: ReadonlyArray<TypeWrite>) => {
      for (const [path, value] of Object.entries(entriesOf(writes))) {
        writePath(path, JSON.parse(value));
      }
    },
    plan: (schemas: ReadonlyArray<Schema.Top>, gateway = GATEWAY) =>
      Effect.runPromiseExit(
        planTypePublish({ schemas, account: ACCOUNT, gateway }).pipe(Effect.provide(layer)),
      ),
    failTagReads: () => {
      tagReadFails = true;
    },
    pin: (input: Omit<Parameters<typeof pinDeclaredTypes>[0], "bindings">) =>
      Effect.runPromiseExit(
        pinDeclaredTypes({ bindings: BINDINGS, ...input }).pipe(Effect.provide(layer)),
      ),
    readPinned: (pin: TypeLockPin) =>
      Effect.runPromiseExit(readPinnedType({ id: ID, pin }).pipe(Effect.provide(layer))),
    gen: (
      input: Omit<Parameters<typeof writeTypeArtifacts>[0], "chain" | "composition">,
      types: Record<string, object> = { [ID]: {} },
      composition?: Parameters<typeof writeTypeArtifacts>[0]["composition"],
    ) =>
      Effect.runPromise(
        writeTypeArtifacts({
          chain: [],
          composition: composition ?? { account: ACCOUNT, domain: GATEWAY, types },
          ...input,
        }).pipe(Effect.provide(layer)),
      ),
    resolve: (input: Partial<ResolveTypeInput> = {}) =>
      Effect.runPromiseExit(
        resolveType({ id: ID, bindings: BINDINGS, ...input }).pipe(Effect.provide(layer)),
      ),
    submit: (
      writes: ReadonlyArray<TypeWrite>,
      submit: (input: { mode: string; args: Record<string, string> }) => Promise<unknown>,
      signing: { mode: string } = { mode: "key", strategy: {} } as never,
    ) => {
      const signer = Layer.succeed(SignerService, { submit } as never);
      return Effect.runPromiseExit(
        submitTypeWrites({
          writes,
          signing: signing as never,
          account: ACCOUNT,
          contract: "dev.everything.near",
          network: "mainnet",
          configDir: "/tmp",
          confirm: { timeoutMs: 50, intervalMs: 1 },
        }).pipe(Effect.provide(Layer.mergeAll(layer, signer))),
      );
    },
  };
}

const failureOf = (exit: Exit.Exit<unknown, TypeResolutionError | TypePublishError>) => {
  if (Exit.isSuccess(exit)) throw new Error("expected resolution to fail");
  const error = exit.cause.reasons.find((r) => r._tag === "Fail")?.error;
  return { reason: error?.reason, detail: error?.detail };
};

describe("resolution returns the exact write a pin names", () => {
  it("resolves the tag's minor through the composition's binding", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    const v1 = profile(V1, 1);
    registry.publish(v1);
    const exit = await registry.resolve();
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({
      account: ACCOUNT,
      minor: 1,
      integrity: typeRecordIntegrity(v1),
      blockHeight: 103,
    });
  });

  it("resolves an account-qualified ID without a binding", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    const exit = await registry.resolve({ id: `${ACCOUNT}/${ID}`, bindings: [] });
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("pins the first write when identical bytes were republished", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    registry.publish(v0);
    const exit = await registry.resolve();
    expect(Exit.isSuccess(exit) && exit.value.blockHeight).toBe(101);
  });

  it.each([
    ["an ID that is not a type ID", { id: "profile" }, "invalidId"],
    ["a short ID no composition in scope publishes", { bindings: [] }, "unbound"],
    [
      "a short ID whose gateway maps to more than one account",
      { bindings: [...BINDINGS, { account: "other.near", gateway: GATEWAY }] },
      "ambiguous",
    ],
  ])("refuses %s", async (_, input, reason) => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    expect(failureOf(await registry.resolve(input)).reason).toBe(reason);
  });

  it("tells an unpublished type from an unreachable registry", async () => {
    expect(failureOf(await fakeRegistry().resolve()).reason).toBe("absent");
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    registry.failTagReads();
    expect(failureOf(await registry.resolve()).reason).toBe("unreachable");
  });
});

describe("resolution refuses what the registry can't vouch for", () => {
  it("refuses a forged record: bytes that don't match the tag", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0, { minor: 0, integrity: typeRecordIntegrity(profile(V1, 0)) });
    expect(failureOf(await registry.resolve()).reason).toBe("integrityFailure");
  });

  it("refuses a record that claims another type or minor", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.write({ kind: "typeRecord", ref, name: "profile", major: 1, minor: 1 }, v0);
    registry.write(
      { kind: "typeTag", ref, name: "profile", major: 1 },
      { minor: 1, integrity: typeRecordIntegrity(v0) },
    );
    expect(failureOf(await registry.resolve())).toEqual({
      reason: "integrityFailure",
      detail: `the record at minor 1 claims ${ID} minor 0`,
    });
  });

  it("refuses a moved tag: behind the pin, or the pinned minor with new bytes", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    const behind = await registry.resolve({ pin: { minor: 1, integrity: "sha384-x" } });
    expect(failureOf(behind).reason).toBe("moved");
    const changed = await registry.resolve({ pin: { minor: 0, integrity: "sha384-x" } });
    expect(failureOf(changed).reason).toBe("moved");
  });

  it("refuses a pinned record whose bytes no longer match the pin", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    registry.publish(profile(V1, 1));
    const exit = await registry.resolve({
      pin: { minor: 0, integrity: typeRecordIntegrity(profile(V1, 0)) },
    });
    expect(failureOf(exit)).toEqual({
      reason: "integrityFailure",
      detail: "minor 0 does not match its pin",
    });
  });

  it("refuses a record overwritten after it was published", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    registry.write(
      { kind: "typeRecord", ref, name: "profile", major: 1, minor: 0 },
      profile({ name: Schema.Boolean }, 0),
    );
    expect(failureOf(await registry.resolve()).reason).toBe("rewritten");
  });

  it("refuses a record deleted and rewritten", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    registry.write({ kind: "typeRecord", ref, name: "profile", major: 1, minor: 0 }, null);
    registry.write(
      { kind: "typeRecord", ref, name: "profile", major: 1, minor: 0 },
      JSON.parse(stableStringify(v0)),
    );
    expect(failureOf(await registry.resolve()).reason).toBe("rewritten");
  });

  it("refuses a non-additive minor over the previous one", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    registry.publish(profile({ name: Schema.Boolean }, 1));
    expect(failureOf(await registry.resolve())).toEqual({
      reason: "notAdditive",
      detail: "minor 1 is not additive over 0: name changed from String to Boolean",
    });
  });

  it("refuses a non-additive minor the caller's pin skipped", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    registry.publish(profile({ fullName: Schema.String }, 1));
    registry.publish(
      profile({ fullName: Schema.String, bio: Schema.optionalKey(Schema.String) }, 2),
    );
    expect(Exit.isSuccess(await registry.resolve())).toBe(true);
    const pinned = await registry.resolve({
      pin: { minor: 0, integrity: typeRecordIntegrity(v0) },
    });
    expect(failureOf(pinned).detail).toContain("minor 1 is not additive over 0");
  });

  it("walks every minor from the pin and accepts an additive chain", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    registry.publish(profile(V1, 1));
    registry.publish(profile(V2, 2));
    const exit = await registry.resolve({ pin: { minor: 0, integrity: typeRecordIntegrity(v0) } });
    expect(Exit.isSuccess(exit) && exit.value.minor).toBe(2);
  });

  it("refuses a chain with a missing minor", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    registry.publish(profile(V2, 2));
    const exit = await registry.resolve({ pin: { minor: 0, integrity: typeRecordIntegrity(v0) } });
    expect(failureOf(exit)).toEqual({ reason: "absent", detail: "minor 1 could not be read" });
  });
});

const declare = (fields: Schema.Struct.Fields, id = ID) =>
  Schema.Struct(fields).annotate({ identifier: id });

describe("bos types publish plans one batch per change", () => {
  it("writes minor 0 and its tag on first publish, which then resolves", async () => {
    const registry = fakeRegistry();
    const exit = await registry.plan([declare(V0)]);
    if (Exit.isFailure(exit)) throw new Error("expected a plan");
    expect(exit.value.types).toEqual([
      { id: ID, minor: 0, integrity: typeRecordIntegrity(profile(V0, 0)), status: "first" },
    ]);
    expect(Object.keys(entriesOf(exit.value.writes)).sort()).toEqual([
      keyPathOf({ kind: "typeRecord", ref, name: "profile", major: 1, minor: 0 }),
      keyPathOf({ kind: "typeTag", ref, name: "profile", major: 1 }),
    ]);
    registry.apply(exit.value.writes);
    const resolved = await registry.resolve();
    expect(Exit.isSuccess(resolved) && resolved.value.minor).toBe(0);
  });

  it("publishes a type that references another gateway's, leaving that one a reference", async () => {
    const Link = declare({ url: Schema.String }, "other.dev/link@1");
    const exit = await fakeRegistry().plan([declare({ ...V0, link: Link })]);
    if (Exit.isFailure(exit)) throw new Error("expected a plan");
    expect(exit.value.types.map((type) => type.id)).toEqual([ID]);
    expect(Object.keys(entriesOf(exit.value.writes)).sort()).toEqual([
      keyPathOf({ kind: "typeRecord", ref, name: "profile", major: 1, minor: 0 }),
      keyPathOf({ kind: "typeTag", ref, name: "profile", major: 1 }),
    ]);
  });

  it("writes nothing for an unchanged type", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    const exit = await registry.plan([declare(V0)]);
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({
      types: [{ id: ID, minor: 0, status: "unchanged" }],
      writes: [],
    });
  });

  it("publishes an additive change as the next minor, which then resolves", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    const exit = await registry.plan([declare(V1)]);
    if (Exit.isFailure(exit)) throw new Error("expected a plan");
    expect(exit.value.types[0]).toMatchObject({ minor: 1, status: "minor" });
    registry.apply(exit.value.writes);
    const resolved = await registry.resolve();
    expect(Exit.isSuccess(resolved) && resolved.value.integrity).toBe(
      typeRecordIntegrity(profile(V1, 1)),
    );
  });

  it.each([
    ["a schema that declares no type ID", () => [Schema.Struct(V0)], "noTypes"],
    [
      "one type ID declared with two shapes",
      () => [declare(V0), Schema.Struct({ owner: declare(V1) })],
      "conflict",
    ],
    ["a type under another gateway", () => [declare(V0, "other.dev/profile@1")], "foreignGateway"],
    [
      "a type outside the closed subset",
      () => [declare({ name: Schema.String.check(Schema.isMinLength(1)) })],
      "closedSubset",
    ],
  ])("refuses %s", async (_, schemas, reason) => {
    expect(failureOf(await fakeRegistry().plan(schemas())).reason).toBe(reason);
  });

  it("refuses a change that is not additive, naming the field", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    const exit = await registry.plan([declare({ name: Schema.Boolean })]);
    expect(failureOf(exit).reason).toBe("notAdditive");
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("name");
  });

  it("refuses a minor whose key already holds other bytes", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    registry.write(
      { kind: "typeRecord", ref, name: "profile", major: 1, minor: 1 },
      JSON.parse(stableStringify(profile(V2, 1))),
    );
    expect(failureOf(await registry.plan([declare(V1)])).reason).toBe("burned");
  });

  it("refuses to extend a published chain that does not verify", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0), { minor: 0, integrity: "sha384-forged" });
    expect(failureOf(await registry.plan([declare(V1)])).reason).toBe("unverified");
  });

  it("refuses when the registry can't be read, rather than publishing as new", async () => {
    const registry = fakeRegistry();
    registry.failTagReads();
    expect(failureOf(await registry.plan([declare(V0)])).reason).toBe("unreachable");
  });
});

describe("bos types publish sends one batch and reads it back", () => {
  const planned = async (registry: ReturnType<typeof fakeRegistry>) => {
    const exit = await registry.plan([declare(V0)]);
    if (Exit.isFailure(exit)) throw new Error("expected a plan");
    return exit.value.writes;
  };

  it("submits every record and tag in one call, confirmed by read-back", async () => {
    const registry = fakeRegistry();
    const writes = await planned(registry);
    const calls: Array<Record<string, string>> = [];
    const exit = await registry.submit(writes, async ({ args }) => {
      calls.push(args);
      registry.apply(writes);
      return { success: true, txHash: "tx_types" };
    });
    expect(Exit.isSuccess(exit) && exit.value).toEqual({ txHash: "tx_types" });
    expect(calls).toEqual([entriesOf(writes)]);
    expect(Exit.isSuccess(await registry.resolve())).toBe(true);
  });

  it("keys a custody submission by the batch, so a retry can't write twice", async () => {
    const registry = fakeRegistry();
    const writes = await planned(registry);
    const keys: Array<unknown> = [];
    const submit = async (input: { idempotencyKey?: string }) => {
      keys.push(input.idempotencyKey);
      registry.apply(writes);
      return { success: true };
    };
    const custody = { mode: "custody", custodyWallet: {} };
    await registry.submit(writes, submit as never, custody);
    await registry.submit(writes, submit as never, custody);
    expect(keys[0]).toMatch(/^bos-types-sha384-/);
    expect(keys[1]).toBe(keys[0]);
  });

  it("fails when the transaction fails", async () => {
    const registry = fakeRegistry();
    const exit = await registry.submit(await planned(registry), async () => {
      throw new Error("rejected");
    });
    expect(failureOf(exit).reason).toBe("submit");
  });

  it("fails when the writes never read back, naming the unverified key", async () => {
    const registry = fakeRegistry();
    const writes = await planned(registry);
    const exit = await registry.submit(writes, async () => ({ success: true }));
    expect(failureOf(exit)).toMatchObject({ reason: "unconfirmed" });
    expect(failureOf(exit).detail).toContain(keyPathOf(writes[0]!.key));
  });
});

describe("bos lock pins declared types", () => {
  const LINK = `${GATEWAY}/link@1`;
  const kept = { account: ACCOUNT, minor: 0, integrity: "sha384-kept", blockHeight: 7 };

  it("resolves a new ID to the exact write it names", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    const exit = await registry.pin({ declared: [ID], existing: undefined });
    expect(Exit.isSuccess(exit) && exit.value).toEqual({
      [ID]: { account: ACCOUNT, minor: 0, integrity: typeRecordIntegrity(v0), blockHeight: 101 },
    });
  });

  it("carries an existing pin forward without reading the registry, and drops undeclared ones", async () => {
    const registry = fakeRegistry();
    registry.failTagReads();
    const exit = await registry.pin({ declared: [ID], existing: { [ID]: kept, [LINK]: kept } });
    expect(Exit.isSuccess(exit) && exit.value).toEqual({ [ID]: kept });
  });

  it("keeps a pin even when a newer minor is published: a minor bump is explicit", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    registry.publish(profile(V1, 1));
    const exit = await registry.pin({ declared: [ID], existing: { [ID]: kept } });
    expect(Exit.isSuccess(exit) && exit.value).toEqual({ [ID]: kept });
  });

  it("fails with the resolution error when a new ID can't be resolved", async () => {
    const exit = await fakeRegistry().pin({ declared: [ID], existing: undefined });
    expect(failureOf(exit)).toEqual({
      reason: "absent",
      detail: `${ACCOUNT} has not published ${ID}`,
    });
  });

  it("binds the composition's own gateway and each bos:// parent, never a local path", () => {
    expect(
      typeBindingsOf({ account: "child.near", domain: "child.dev" }, [
        "bos://dev.everything.near/everything.dev",
        "../parent/bos.app.ts",
      ]),
    ).toEqual([
      { account: "child.near", gateway: "child.dev" },
      { account: "dev.everything.near", gateway: "everything.dev" },
    ]);
  });
});

describe("bos check --leg manifest reads through the pin", () => {
  const pinOf = (record: TypeRecord, blockHeight: number): TypeLockPin => ({
    account: ACCOUNT,
    minor: record.minor,
    integrity: typeRecordIntegrity(record),
    blockHeight,
  });

  it("reads the pinned minor, not the latest, once a newer minor is published", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    registry.publish(profile(V1, 1));
    const exit = await registry.readPinned(pinOf(v0, 101));
    expect(Exit.isSuccess(exit) && exit.value).toEqual(v0);
  });

  it("refuses a pinned minor whose bytes no longer match the pin", async () => {
    const registry = fakeRegistry();
    registry.publish(profile(V0, 0));
    const exit = await registry.readPinned({
      ...pinOf(profile(V0, 0), 101),
      integrity: "sha384-x",
    });
    expect(failureOf(exit)).toEqual({
      reason: "integrityFailure",
      detail: "minor 0 does not match its pin",
    });
  });

  it("refuses a pin that names a different first write", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    const exit = await registry.readPinned(pinOf(v0, 7));
    expect(failureOf(exit)).toEqual({
      reason: "moved",
      detail: "minor 0 was first written at block 101, pinned at 7",
    });
  });

  const withLock = (pins?: Record<string, TypeLockPin>) => {
    const root = mkdtempSync(join(tmpdir(), "types-gen-"));
    writeLockfileSync(
      lockfileOf({
        account: ACCOUNT,
        gateway: GATEWAY,
        config: { account: ACCOUNT, domain: GATEWAY, app: { host: {}, ui: {}, api: {} } } as never,
        ...(pins ? { types: pins } : {}),
      }),
      root,
    );
    return root;
  };
  const files = [`${TYPES_DIR}/index.ts`, `${TYPES_DIR}/schema.json`];

  it("writes the module and JSON Schema from the pinned records, byte-stable on a rerun", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    const root = withLock({ [ID]: pinOf(v0, 101) });
    try {
      expect(await registry.gen({ root, dryRun: false })).toEqual({ generated: files, failed: [] });
      const first = files.map((file) => readFileSync(join(root, file), "utf8"));
      expect(first[0]).toContain("export const Everything_dev_profile_1");
      await registry.gen({ root, dryRun: false });
      expect(files.map((file) => readFileSync(join(root, file), "utf8"))).toEqual(first);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes nothing and names the type when it isn't pinned yet", async () => {
    const root = withLock();
    try {
      expect(await fakeRegistry().gen({ root, dryRun: false })).toEqual({
        generated: [],
        failed: [`declared but not pinned: ${ID} — run \`bos lock\` and commit the result`],
      });
      expect(existsSync(join(root, TYPES_DIR))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes nothing when a pinned read fails", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    const root = withLock({ [ID]: { ...pinOf(v0, 101), integrity: "sha384-x" } });
    try {
      expect(await registry.gen({ root, dryRun: false })).toEqual({
        generated: [],
        failed: [`${ID}: minor 0 does not match its pin`],
      });
      expect(existsSync(join(root, TYPES_DIR))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes nothing when a pinned type references one that isn't declared", async () => {
    const registry = fakeRegistry();
    const link = Schema.Struct({ url: Schema.String }).annotate({
      identifier: `${GATEWAY}/link@1`,
    });
    const withLink = profile({ ...V0, link }, 0);
    registry.publish(withLink);
    const root = withLock({ [ID]: pinOf(withLink, 101) });
    try {
      expect(await registry.gen({ root, dryRun: false })).toEqual({
        generated: [],
        failed: [`${ID} references ${GATEWAY}/link@1, which is not declared — declare it in types`],
      });
      expect(existsSync(join(root, TYPES_DIR))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses two declarations that compile to the same short ID", async () => {
    const qualified = `${ACCOUNT}/${ID}`;
    const root = withLock();
    try {
      expect(
        await fakeRegistry().gen({ root, dryRun: false }, { [ID]: {}, [qualified]: {} }),
      ).toEqual({
        generated: [],
        failed: [`${qualified} and ${ID} both compile to ${ID} — declare one`],
      });
      expect(existsSync(join(root, TYPES_DIR))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lists the files on a dry run without reading the registry or the lockfile", async () => {
    const registry = fakeRegistry();
    registry.failTagReads();
    expect(await registry.gen({ root: "/nonexistent", dryRun: true })).toEqual({
      generated: files,
      failed: [],
    });
  });
});

describe("a composition's own terms", () => {
  const SOURCE = "types/profile.ts";
  const local = { [ID]: { source: SOURCE } };
  const project = (body: string, pins?: Record<string, TypeLockPin>) => {
    const root = mkdtempSync(join(__dirname, ".types-source-"));
    mkdirSync(join(root, "types"));
    writeFileSync(join(root, SOURCE), `import { Schema } from "effect";\n${body}\n`);
    writeLockfileSync(
      lockfileOf({
        account: ACCOUNT,
        gateway: GATEWAY,
        config: { account: ACCOUNT, domain: GATEWAY, app: { host: {}, ui: {}, api: {} } } as never,
        ...(pins ? { types: pins } : {}),
      }),
      root,
    );
    return root;
  };
  const profileWith = (fields: string) =>
    `export const Profile = Schema.Struct({ ${fields} }).annotate({ identifier: "${ID}" });`;
  const moduleOf = (root: string) => readFileSync(join(root, TYPES_DIR, "index.ts"), "utf8");
  const inProject = async (root: string, check: () => Promise<void>) => {
    try {
      await check();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it("compiles a local term before it's published", async () => {
    const root = project(profileWith("name: Schema.String, bio: Schema.String"));
    await inProject(root, async () => {
      expect((await fakeRegistry().gen({ root, dryRun: false }, local)).failed).toEqual([]);
      expect(moduleOf(root)).toContain('"bio": string');
    });
  });

  it("uses the pin once there is one, not the local file", async () => {
    const registry = fakeRegistry();
    const v0 = profile(V0, 0);
    registry.publish(v0);
    const root = project(profileWith("name: Schema.String, bio: Schema.String"), {
      [ID]: { account: ACCOUNT, minor: 0, integrity: typeRecordIntegrity(v0), blockHeight: 101 },
    });
    await inProject(root, async () => {
      expect((await registry.gen({ root, dryRun: false }, local)).failed).toEqual([]);
      expect(moduleOf(root)).not.toContain("bio");
    });
  });

  it("applies the publish checks to a local term", async () => {
    const root = project(profileWith("name: Schema.Unknown"));
    await inProject(root, async () => {
      expect(await fakeRegistry().gen({ root, dryRun: false }, local)).toEqual({
        generated: [],
        failed: [
          `${SOURCE}: ${ID} is outside the closed subset\n  name: is Unknown, which leaves the type open`,
        ],
      });
    });
  });

  it("leaves another gateway's type in a local term as a reference to declare", async () => {
    const link = `const Link = Schema.Struct({ url: Schema.String }).annotate({ identifier: "other.dev/link@1" });`;
    const root = project(`${link}\n${profileWith("link: Link")}`);
    await inProject(root, async () => {
      expect(await fakeRegistry().gen({ root, dryRun: false }, local)).toEqual({
        generated: [],
        failed: [`${ID} references other.dev/link@1, which is not declared — declare it in types`],
      });
    });
  });

  it("names a declared ID its source file doesn't declare", async () => {
    const root = project(profileWith("name: Schema.String"));
    const other = `${GATEWAY}/other@1`;
    await inProject(root, async () => {
      expect(
        await fakeRegistry().gen(
          { root, dryRun: false },
          { ...local, [other]: { source: SOURCE } },
        ),
      ).toEqual({ generated: [], failed: [`${other}: ${SOURCE} does not declare it`] });
    });
  });

  it("fails loud when a source claims another composition's type (#1913)", async () => {
    const root = project(profileWith("name: Schema.String"));
    const foreign = "other.dev/profile@1";
    await inProject(root, async () => {
      expect(
        await fakeRegistry().gen({ root, dryRun: false }, { [foreign]: { source: SOURCE } }),
      ).toEqual({
        generated: [],
        failed: [
          `${foreign}: gateway ≠ this app's \`domain\` (everything.dev) — owning a type requires the type to live on the app's own gateway`,
        ],
      });
    });
  });

  it("takes a source only on the composition's own gateway and account", () => {
    const types = {
      [ID]: { source: "a.ts" },
      [`${ACCOUNT}/${GATEWAY}/own@1`]: { source: "b.ts" },
      [`someone-else.near/${GATEWAY}/theirs@1`]: { source: "c.ts" },
      "other.dev/foreign@1": { source: "d.ts" },
      [`${GATEWAY}/pinned@1`]: {},
    };
    expect([...localTypeSources({ account: ACCOUNT, domain: GATEWAY, types })]).toEqual([
      [ID, "a.ts"],
      [`${ACCOUNT}/${GATEWAY}/own@1`, "b.ts"],
    ]);
  });

  it("names every local-source declaration that cannot be owned (#1913)", () => {
    const types = {
      [ID]: { source: "a.ts" },
      "other.dev/foreign@1": { source: "d.ts" },
      "malformed id": { source: "e.ts" },
      [`someone-else.near/${GATEWAY}/theirs@1`]: { source: "c.ts" },
      [`${GATEWAY}/pinned@1`]: {},
    };
    expect(classifyDeclaredTypes({ account: ACCOUNT, domain: GATEWAY, types }).problems).toEqual([
      {
        id: "other.dev/foreign@1",
        detail: expect.stringContaining("gateway ≠ this app's `domain`"),
      },
      { id: "malformed id", detail: expect.stringContaining("not a type id") },
      {
        id: `someone-else.near/${GATEWAY}/theirs@1`,
        detail: expect.stringContaining("account ≠ this app's `account`"),
      },
    ]);
  });

  it("the empty-identity app owns nothing — the no-domain case names the remedy (#1913)", () => {
    const types = { [ID]: { source: "a.ts" } };
    expect(classifyDeclaredTypes({ account: ACCOUNT, domain: "", types }).problems).toEqual([
      { id: ID, detail: expect.stringContaining("authors no `domain`") },
    ]);
  });

  it("declarations without a local source stay with the drift machinery", () => {
    const types = { "other.dev/foreign@1": {} };
    expect(classifyDeclaredTypes({ account: ACCOUNT, domain: GATEWAY, types }).problems).toEqual(
      [],
    );
  });

  it("gen fails with the named remedy instead of reporting success on nothing (#1913)", async () => {
    const registry = fakeRegistry();
    const root = mkdtempSync(join(tmpdir(), "types-no-domain-"));
    try {
      const result = await registry.gen(
        { root, dryRun: false },
        { [ID]: { source: "a.ts" } },
        { account: ACCOUNT, domain: "", types: { [ID]: { source: "a.ts" } } },
      );
      expect(result.failed).toEqual([
        `${ID}: the app authors no \`domain\`, so it cannot own types — set \`domain\` to the type's gateway`,
      ]);
      expect(result.generated).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets bos lock leave an unpublished local term unpinned, but not a remote one", async () => {
    const registry = fakeRegistry();
    const kept = await registry.pin({ declared: [ID], existing: undefined, local: new Set([ID]) });
    expect(Exit.isSuccess(kept) && kept.value).toEqual({});
    const refused = await registry.pin({ declared: [ID], existing: undefined });
    expect(failureOf(refused)).toMatchObject({ reason: "absent" });
  });
});
