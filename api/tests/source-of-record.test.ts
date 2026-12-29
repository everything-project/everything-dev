import { sql } from "drizzle-orm";
import { Context, Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { DatabaseTag } from "@/db/layer";
import {
  buildSourceOfRecord,
  CONTENT_REF_PATTERN,
  type ContentRef,
  canonicalManifestBytes,
  type SnapshotManifest,
  SOURCE_SNAPSHOT_SCHEMA_VERSION,
} from "@/lib/source-of-record";
import { authedContext, getPluginClient, getTestEffectContext } from "./setup";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const NS = { account: "source-test.near", gateway: "source-test.dev" };

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

const testDb = async () => {
  await getPluginClient(authedContext("operator-1"));
  return Context.get(getTestEffectContext() as never, DatabaseTag);
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

/** Run an effect expected to fail; resolve to the typed error for assertions. */
const failureOf = async <A, E>(
  effect: Effect.Effect<A, E>,
): Promise<{ _tag?: string; reason?: string; ref?: string }> =>
  (await Effect.runPromise(effect).catch((error: unknown) => error)) as {
    _tag?: string;
    reason?: string;
    ref?: string;
  };

const snapshotFiles = [
  { path: "bos.app.ts", contentBase64: b64("export default {}\n") },
  { path: "ui/src/routes/index.tsx", contentBase64: b64("export default () => null\n") },
  { path: "api/src/contract.ts", contentBase64: b64("export const contract = {}\n") },
];

describe("the snapshot manifest", () => {
  it("digests canonically — file order never changes the ref", () => {
    const manifest: SnapshotManifest = {
      schemaVersion: SOURCE_SNAPSHOT_SCHEMA_VERSION,
      account: NS.account,
      gateway: NS.gateway,
      config: "export default {}",
      files: [
        { path: "b.ts", digest: "b".repeat(64) },
        { path: "a.ts", digest: "a".repeat(64) },
      ],
    };
    const reordered: SnapshotManifest = { ...manifest, files: [...manifest.files].reverse() };
    expect(canonicalManifestBytes(manifest)).toEqual(canonicalManifestBytes(reordered));
    expect(canonicalManifestBytes(manifest).toString("utf8")).toContain('"a.ts"');
  });
});

describe("the source-of-record over the store", () => {
  it("put → get round-trips verified", async () => {
    const db = await testDb();
    const source = buildSourceOfRecord(db);
    const put = await Effect.runPromise(
      source.put({
        account: NS.account,
        gateway: NS.gateway,
        config: "export default {}",
        files: snapshotFiles,
      }),
    );
    expect(put.ref).toMatch(CONTENT_REF_PATTERN);
    expect(put.unchanged).toBe(false);
    expect(Object.keys(put.integrity)).toHaveLength(3);

    const got = await Effect.runPromise(
      source.get({ ref: put.ref, account: NS.account, gateway: NS.gateway }),
    );
    expect(got.manifest.schemaVersion).toBe(SOURCE_SNAPSHOT_SCHEMA_VERSION);
    expect(got.manifest.config).toBe("export default {}");
    expect(got.files.map((file) => file.path)).toEqual([
      "api/src/contract.ts",
      "bos.app.ts",
      "ui/src/routes/index.tsx",
    ]);
    for (const file of got.files) {
      expect(put.integrity[file.path]).toBe(file.digest);
    }
  });

  it("put is idempotent — identical content returns the same ref, unchanged", async () => {
    const db = await testDb();
    const source = buildSourceOfRecord(db);
    const input = {
      account: NS.account,
      gateway: NS.gateway,
      config: "export default {}",
      files: snapshotFiles,
    };
    const first = await Effect.runPromise(source.put(input));
    const repeat = await Effect.runPromise(source.put(input));
    expect(repeat.ref).toBe(first.ref);
    expect(repeat.unchanged).toBe(true);
  });

  it("a tampered blob fails verification loudly", async () => {
    const db = await testDb();
    const source = buildSourceOfRecord(db);
    const put = await Effect.runPromise(
      source.put({ account: NS.account, gateway: NS.gateway, config: "c", files: snapshotFiles }),
    );
    await db.execute(
      sql`UPDATE source_blobs SET bytes = ${b64("tampered bytes")} WHERE digest = ${
        put.integrity["api/src/contract.ts"]
      }`,
    );

    const failure = await failureOf(
      source.get({ ref: put.ref, account: NS.account, gateway: NS.gateway }),
    );
    expect(failure._tag).toBe("SourceVerificationFailed");
    expect(String(failure.reason)).toContain("api/src/contract.ts");
  });

  it("a foreign namespace cannot read — no existence leak", async () => {
    const db = await testDb();
    const source = buildSourceOfRecord(db);
    const put = await Effect.runPromise(
      source.put({ account: NS.account, gateway: NS.gateway, config: "c", files: snapshotFiles }),
    );
    const failure = await failureOf(
      source.get({
        ref: put.ref as ContentRef,
        account: "attacker.near",
        gateway: NS.gateway,
      }),
    );
    expect(failure._tag).toBe("SourceNotFound");
    expect(failure.ref).toBe(put.ref);
  });

  it("refuses traversing paths and refuses the snapshot loudly", async () => {
    const db = await testDb();
    const source = buildSourceOfRecord(db);
    const failure = await failureOf(
      source.put({
        account: NS.account,
        gateway: NS.gateway,
        config: "c",
        files: [{ path: "../escape.ts", contentBase64: b64("nope") }],
      }),
    );
    expect(failure._tag).toBe("SnapshotInvalid");
    expect(String(failure.reason)).toContain("../escape.ts");
  });

  it("list returns the namespace's history, newest first", async () => {
    const db = await testDb();
    const source = buildSourceOfRecord(db);
    const first = await Effect.runPromise(
      source.put({ account: NS.account, gateway: NS.gateway, config: "v1", files: [] }),
    );
    const second = await Effect.runPromise(
      source.put({ account: NS.account, gateway: NS.gateway, config: "v2", files: [] }),
    );
    const snapshots = await Effect.runPromise(source.list(NS.account, NS.gateway));
    const refs = snapshots.map((snapshot) => snapshot.ref);
    expect(refs).toContain(first.ref);
    expect(refs).toContain(second.ref);
    expect(refs[0]).toBe(second.ref);
    const foreign = await Effect.runPromise(source.list("other.near", NS.gateway));
    expect(foreign).toHaveLength(0);
  });
});

describe("the source routes", () => {
  const ROUTE_NS = { account: "vault-test.near", gateway: "vault-test.dev" };

  it("put and get over the composed router enforce namespace auth", async () => {
    const client = await getPluginClient(authedContext("operator-1"));
    const put = await client.hosting.source.put({
      account: ROUTE_NS.account,
      gateway: ROUTE_NS.gateway,
      config: "export default {}",
      files: [{ path: "README.md", contentBase64: b64("# hi\n") }],
    });
    expect(put.ref).toMatch(CONTENT_REF_PATTERN);
    const got = await client.hosting.source.get({
      ref: put.ref,
      account: ROUTE_NS.account,
      gateway: ROUTE_NS.gateway,
    });
    expect(got.manifest.files[0]?.path).toBe("README.md");
    const list = await client.hosting.source.list({
      account: ROUTE_NS.account,
      gateway: ROUTE_NS.gateway,
    });
    expect(list.snapshots.map((snapshot) => snapshot.ref)).toContain(put.ref);
  });

  it("refuses a foreign namespace", async () => {
    const client = await getPluginClient(authedContext("operator-1"));
    await expect(
      client.hosting.source.put({
        account: "not-yours.near",
        gateway: ROUTE_NS.gateway,
        config: "c",
        files: [],
      }),
    ).rejects.toThrow();
  });

  it("refuses unauthenticated calls", async () => {
    const client = await getPluginClient();
    await expect(
      client.hosting.source.put({
        account: NS.account,
        gateway: NS.gateway,
        config: "c",
        files: [],
      }),
    ).rejects.toThrow();
  });
});
