import { Effect, Exit, Layer, Schema } from "effect";
import { stableStringify } from "every-plugin/version-manifest";
import { describe, expect, it } from "vitest";
import {
  RegistryClient,
  type RegistryClientShape,
  RegistryError,
  type RegistryHistoryEntry,
} from "../../src/services/registry/client";
import { compositionRefOf, keyPathOf, type RegistryKey } from "../../src/services/registry/keys";
import {
  type TypeRecord,
  typeRecordIntegrity,
  typeRecords,
} from "../../src/services/schema-artifacts/record";
import {
  type ResolveTypeInput,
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
    failTagReads: () => {
      tagReadFails = true;
    },
    resolve: (input: Partial<ResolveTypeInput> = {}) =>
      Effect.runPromiseExit(
        resolveType({ id: ID, bindings: BINDINGS, ...input }).pipe(Effect.provide(layer)),
      ),
  };
}

const failureOf = (exit: Exit.Exit<unknown, TypeResolutionError>) => {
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
