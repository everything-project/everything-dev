import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Schema } from "effect";
import { stableStringify } from "every-plugin/version-manifest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerLock } from "../../src/handlers/lock";
import type { BosBuilder } from "../../src/handlers/shared";
import { freezeCompositionLock } from "../../src/services/lockfile/freeze";
import { parseLockfile } from "../../src/services/lockfile/schema";
import {
  RegistryClient,
  type RegistryClientShape,
  RegistryError,
} from "../../src/services/registry/client";
import { compositionRefOf, keyPathOf, type RegistryKey } from "../../src/services/registry/keys";
import { decodeBosConfig } from "../../src/services/resolution/parse";
import { ResolutionSession, ResolutionSessionService } from "../../src/services/resolution/session";
import { typeRecordIntegrity, typeRecords } from "../../src/services/schema-artifacts/record";
import { typeTagOf } from "../../src/services/schema-artifacts/resolve";
import type { RuntimeConfig } from "../../src/types";

const PARENT = { account: "dev.everything.near", gateway: "everything.dev" };
const PROFILE = `${PARENT.gateway}/profile@1`;
const LINK = `${PARENT.gateway}/link@1`;
const record = typeRecords(
  Schema.Struct({ name: Schema.String }).annotate({ identifier: PROFILE }),
  0,
).get(PROFILE);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lock-handler-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function registry(reachable: boolean) {
  const ref = compositionRefOf({ accountId: PARENT.account, gatewayId: PARENT.gateway });
  const store = new Map<string, unknown>([
    [keyPathOf({ kind: "typeTag", ref, name: "profile", major: 1 }), typeTagOf(record!)],
    [
      keyPathOf({ kind: "typeRecord", ref, name: "profile", major: 1, minor: 0 }),
      JSON.parse(stableStringify(record)),
    ],
  ]);
  const unreachable = (key: RegistryKey) =>
    new RegistryError({ key: keyPathOf(key), kind: "unreachable" });
  const client = {
    read: async (key: RegistryKey) => {
      if (!reachable) throw unreachable(key);
      if (!store.has(keyPathOf(key))) {
        throw new RegistryError({ key: keyPathOf(key), kind: "absent" });
      }
      return store.get(keyPathOf(key));
    },
    history: async (key: RegistryKey) => {
      if (!reachable) throw unreachable(key);
      const value = store.get(keyPathOf(key));
      return value === undefined ? [] : [{ blockHeight: 42, blockTimestampNs: "0", value }];
    },
  } as unknown as RegistryClientShape;
  return Layer.succeed(RegistryClient, RegistryClient.of(client));
}

const configWith = (types: Record<string, object>) =>
  decodeBosConfig({
    account: "child.near",
    domain: "child.dev",
    app: { host: {}, ui: {}, api: {} },
    types,
  });

function lock(
  types: Record<string, object>,
  input: { check: boolean },
  reachable = true,
  parentAccount = PARENT.account,
) {
  const session = ResolutionSession.fromParts({
    config: configWith(types),
    runtime: {} as RuntimeConfig,
    root: dir,
    source: { extended: [`bos://${parentAccount}/${PARENT.gateway}`] },
  });
  const layer = Layer.mergeAll(
    registry(reachable),
    Layer.succeed(ResolutionSessionService, session),
  );
  type Handler = (
    opts: unknown,
    input: unknown,
  ) => Generator<
    Effect.Effect<unknown, never, RegistryClient | ResolutionSessionService>,
    unknown,
    never
  >;
  const builder = {
    lock: {
      effect: (fn: Handler) => (opts: unknown, value: unknown) =>
        Effect.runPromise(Effect.gen(() => fn(opts, value)).pipe(Effect.provide(layer))),
    },
  } as unknown as BosBuilder;
  const router = registerLock(builder) as unknown as {
    lock: (opts: unknown, input: unknown) => Promise<Record<string, unknown>>;
  };
  return router.lock({ context: {} }, input);
}

const pinsOnDisk = () => parseLockfile(readFileSync(join(dir, "bos.lock.json"), "utf8")).types;

describe("bos lock pins declared types", () => {
  it("resolves a type declared through the parent's gateway and pins the exact write", async () => {
    const result = await lock({ [PROFILE]: {} }, { check: false });
    expect(result.status).toBe("written");
    expect(pinsOnDisk()).toEqual({
      [PROFILE]: {
        account: PARENT.account,
        minor: 0,
        integrity: typeRecordIntegrity(record!),
        blockHeight: 42,
      },
    });
  });

  it("--check reads no registry and names a newly declared type", async () => {
    await lock({ [PROFILE]: {} }, { check: false });
    const result = await lock({ [PROFILE]: {}, [LINK]: {} }, { check: true }, false);
    expect(result).toMatchObject({ status: "drift", code: 1 });
    expect(result.drift).toEqual([
      `declared but not pinned: ${LINK} — run \`bos lock\` and commit the result`,
    ]);
  });

  it("carries pins forward without reading the registry, and drops a removed declaration", async () => {
    await lock({ [PROFILE]: {} }, { check: false });
    const pinned = pinsOnDisk();
    expect((await lock({ [PROFILE]: {} }, { check: false }, false)).status).not.toBe("error");
    expect(pinsOnDisk()).toEqual(pinned);
    await lock({}, { check: false }, false);
    expect(pinsOnDisk()).toBeUndefined();
  });

  it("refuses a type it can't resolve, naming the ID", async () => {
    const result = await lock({ [LINK]: {} }, { check: false });
    expect(result).toEqual({
      status: "error",
      path: "",
      error: `${LINK}: ${PARENT.account} has not published ${LINK}`,
    });
  });

  it("re-resolves a pin whose ID now binds to another account, and --check names it", async () => {
    await lock({ [PROFILE]: {} }, { check: false });
    const moved = "someone-else.near";
    const check = await lock({ [PROFILE]: {} }, { check: true }, false, moved);
    expect(check).toMatchObject({ status: "drift", code: 1 });
    expect(check.drift).toEqual([
      `${PROFILE} now binds to ${moved}, pinned to ${PARENT.account} — run \`bos lock\` and commit the result`,
    ]);
    expect(await lock({ [PROFILE]: {} }, { check: false }, true, moved)).toEqual({
      status: "error",
      path: "",
      error: `${PROFILE}: ${moved} has not published ${PROFILE}`,
    });
  });

  it("leaves the composition's own unpublished term unpinned, and --check says to publish it", async () => {
    const own = "child.dev/note@1";
    const types = { [own]: { source: "types/note.ts" } };
    expect((await lock(types, { check: false })).status).toBe("written");
    expect(pinsOnDisk()).toBeUndefined();
    const check = await lock(types, { check: true }, false);
    expect(check).toMatchObject({ status: "drift", code: 1 });
    expect(check.drift).toEqual([
      `local and not yet published: ${own} — run \`bos types publish\`, then run \`bos lock\` and commit the result`,
    ]);
  });

  it("keeps pins when another writer refreezes the composition", async () => {
    await lock({ [PROFILE]: {} }, { check: false });
    const pinned = pinsOnDisk();
    await freezeCompositionLock(dir, configWith({ [PROFILE]: {} }));
    expect(pinsOnDisk()).toEqual(pinned);
  });
});
