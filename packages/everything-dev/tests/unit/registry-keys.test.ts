import { describe, expect, it } from "vitest";
import {
  networkIdForAccount,
  type RegistryKey,
  registryBaseUrlForNetwork,
  registryClientShape,
  registryNamespaceForNetwork,
} from "../../src/services/registry/client";
import { deployRecordTsOf } from "../../src/services/registry/deploy-record";
import {
  compositionRefOf,
  keyPathOf,
  parseCompositionRef,
  parseRegistryKey,
  RegistryRefError,
  versionsPrefixOf,
} from "../../src/services/registry/keys";
import {
  deployAuditKeyOf,
  getManifestKey,
  getVersionKey,
} from "../../src/services/registry/pointer";

/**
 * Golden wire-key tests (sprint registry-primitive, ticket 01): every
 * registry read and write derives its FastKV key from `keyPathOf`, and every
 * runtime ref parses through `parseCompositionRef` — these tests pin the wire
 * forms and encode the invariant the whole sprint exists to make provable:
 *
 *   the account segment is the signing namespace (dev.everything.near);
 *   the gateway segment is the runtime's domain (everything.dev);
 *   no derivation may confuse the two — the gateway is never an account.
 *
 * The gateway-incident form (bos://dev.everything.near/dev.everything.dev —
 * an abandoned dead-end runtime) is asserted as a VALID ref (it parses) but
 * its keys are distinct from the root's: reading the root's manifest never
 * touches the dead end's namespace.
 */

const ROOT_REF = "bos://dev.everything.near/everything.dev";

describe("parseCompositionRef / compositionRefOf", () => {
  it("parses the production root into account and gateway", () => {
    expect(parseCompositionRef(ROOT_REF)).toEqual({
      accountId: "dev.everything.near",
      gatewayId: "everything.dev",
      path: [],
    });
  });

  it("keeps sub-path segments for nested config keys and strips fragments", () => {
    expect(parseCompositionRef("bos://a.near/g.dev/team/app#anchor")).toEqual({
      accountId: "a.near",
      gatewayId: "g.dev",
      path: ["team", "app"],
    });
  });

  it("round-trips through compositionRefOf", () => {
    expect(
      compositionRefOf({ accountId: "dev.everything.near", gatewayId: "everything.dev" }),
    ).toBe(ROOT_REF);
  });

  it("rejects malformed refs loudly", () => {
    expect(() => parseCompositionRef("https://a.near/g")).toThrow(RegistryRefError);
    expect(() => parseCompositionRef("bos://only-account")).toThrow(RegistryRefError);
    expect(() => compositionRefOf({ accountId: "", gatewayId: "g" })).toThrow(RegistryRefError);
  });

  it("rejects un-decodable percent sequences as a typed ref error, not a raw URIError", () => {
    expect(() => parseCompositionRef("bos://a.near/gateway/%zz")).toThrow(RegistryRefError);
  });
});

describe("keyPathOf — golden wire keys", () => {
  it.each([
    [
      { kind: "runtimeConfig", ref: ROOT_REF } as const,
      "apps/dev.everything.near/everything.dev/bos.config.json",
    ],
    [
      { kind: "runtimeConfig", ref: ROOT_REF, path: ["team", "app"] } as const,
      "apps/dev.everything.near/everything.dev/team/app/bos.config.json",
    ],
    [
      { kind: "manifest", ref: ROOT_REF } as const,
      "apps/dev.everything.near/everything.dev/manifest.json",
    ],
    [
      { kind: "manifestRecord", ref: ROOT_REF, digest: "abc123" } as const,
      "apps/dev.everything.near/everything.dev/manifests/abc123.json",
    ],
    [
      { kind: "version", ref: ROOT_REF, version: "2.0.0-rc.31" } as const,
      "apps/dev.everything.near/everything.dev/versions/2.0.0-rc.31.json",
    ],
    [
      { kind: "deployRecord", ref: ROOT_REF, ts: "2026-11-03T05-25-02" } as const,
      "apps/dev.everything.near/everything.dev/deploys/2026-11-03T05-25-02.json",
    ],
  ])("%s → %s", (key, expected) => {
    expect(keyPathOf(key)).toBe(expected);
  });

  it("the dead-end gateway's keys never collide with the root's", () => {
    const root = keyPathOf({ kind: "manifest", ref: ROOT_REF });
    const deadEnd = keyPathOf({
      kind: "manifest",
      ref: "bos://dev.everything.near/dev.everything.dev",
    });
    expect(root).toBe("apps/dev.everything.near/everything.dev/manifest.json");
    expect(deadEnd).toBe("apps/dev.everything.near/dev.everything.dev/manifest.json");
    expect(root).not.toBe(deadEnd);
  });

  it("rejects multi-segment versions and deploy timestamps", () => {
    expect(() => keyPathOf({ kind: "version", ref: ROOT_REF, version: "rc.30/extra" })).toThrow(
      RegistryRefError,
    );
    expect(() => keyPathOf({ kind: "deployRecord", ref: ROOT_REF, ts: "a/b" })).toThrow(
      RegistryRefError,
    );
    expect(() => keyPathOf({ kind: "manifestRecord", ref: ROOT_REF, digest: "a/b" })).toThrow(
      RegistryRefError,
    );
  });
});

describe("parseRegistryKey — a remote's registry key in text form (#1444)", () => {
  it.each([
    ["plugins/registry", ["plugins", "registry"]],
    ["plugins/a.ui", ["plugins", "a.ui"]],
    ["plugins/a/ui", ["plugins", "a", "ui"]],
    ["app/host", ["app", "host"]],
    ["app/host/ui", ["app", "host", "ui"]],
  ])("parses <namespace>/<account>/<gateway>/%s", (text, path) => {
    expect(parseRegistryKey(`contextual.near/alice.near/app.example/${text}`)).toEqual({
      namespace: "contextual.near",
      ref: "bos://alice.near/app.example",
      path,
    });
  });

  it.each([
    "alice.tg",
    "alice.testnet",
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "0x0123456789abcdef0123456789abcdef01234567",
  ])("accepts any NEAR account id, such as %s", (accountId) => {
    expect(parseRegistryKey(`contextual.near/${accountId}/app.example/plugins/x`).ref).toBe(
      `bos://${accountId}/app.example`,
    );
  });

  it.each([
    "https://cdn.example/bundles/alice.near/app.example/registry/",
    "http://localhost:3014/remoteEntry.js",
    "bos://alice.near/app.example#plugins.registry",
    "alice.near/app.example/plugins/registry",
    "contextual.near/alice.near/app.example/registry",
    "contextual.near/alice.near/app.example/plugins/registry/ssr",
    "contextual.near/Alice.near/app.example/plugins/x",
    "contextual.near/alice..near/app.example/plugins/x",
  ])("rejects %s", (text) => {
    expect(() => parseRegistryKey(text)).toThrow(RegistryRefError);
  });
});

describe("registry URL derivation — the one function", () => {
  it("derives the mainnet base and namespace from the account suffix", () => {
    expect(networkIdForAccount("dev.everything.near")).toBe("mainnet");
    expect(registryBaseUrlForNetwork("mainnet")).toBe("https://kv.main.fastnear.com");
    expect(registryNamespaceForNetwork("mainnet")).toBe("dev.everything.near");
  });

  it("derives testnet for .testnet accounts", () => {
    expect(networkIdForAccount("dev.allthethings.testnet")).toBe("testnet");
    expect(registryBaseUrlForNetwork("testnet")).toBe("https://kv.test.fastnear.com");
    expect(registryNamespaceForNetwork("testnet")).toBe("dev.allthethings.testnet");
  });

  it("a registry override replaces the namespace at both networks", () => {
    expect(registryNamespaceForNetwork("mainnet", "custom.near")).toBe("custom.near");
    expect(registryNamespaceForNetwork("testnet", "custom.testnet")).toBe("custom.testnet");
  });
});

describe("RegistryClient — read semantics", () => {
  const manifestKey: RegistryKey = { kind: "manifest", ref: ROOT_REF };
  const jsonResponse = (body: unknown, status = 200): Response =>
    ({
      ok: status < 400,
      status,
      json: async () => body,
    }) as unknown as Response;

  const fetchServing = (value: unknown) => async () =>
    jsonResponse({ entries: [{ value, key: "apps/x" }] });

  it("reads an entry and parses string-encoded values", async () => {
    const value = await registryClientShape.read(manifestKey, {
      fetchImpl: fetchServing(JSON.stringify({ frameworkVersion: "2.0.0-rc.31" })),
    });
    expect(value).toEqual({ frameworkVersion: "2.0.0-rc.31" });
  });

  it("absent (empty entries) → RegistryError kind absent", async () => {
    const outcome = registryClientShape
      .read(manifestKey, {
        fetchImpl: fetchServing(undefined),
      })
      .catch((error: unknown) => error);
    await expect(outcome).resolves.toMatchObject({
      _tag: "RegistryError",
      kind: "absent",
      key: "apps/dev.everything.near/everything.dev/manifest.json",
    });
  });

  it("unreachable (HTTP 500) → RegistryError kind unreachable", async () => {
    const outcome = registryClientShape
      .read(manifestKey, { fetchImpl: async () => jsonResponse({}, 500) })
      .catch((error: unknown) => error);
    await expect(outcome).resolves.toMatchObject({ _tag: "RegistryError", kind: "unreachable" });
  });

  it("readOrNull collapses absent to null but rethrows unreachable", async () => {
    await expect(
      registryClientShape.readOrNull(manifestKey, { fetchImpl: fetchServing(undefined) }),
    ).resolves.toBeNull();
    await expect(
      registryClientShape.readOrNull(manifestKey, { fetchImpl: async () => jsonResponse({}, 503) }),
    ).rejects.toMatchObject({ _tag: "RegistryError", kind: "unreachable" });
  });

  it("the read URL encodes the full key as one path segment", async () => {
    let seen: string | undefined;
    await registryClientShape.read(manifestKey, {
      fetchImpl: async (input) => {
        seen = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        return jsonResponse({ entries: [{ value: { ok: true } }] });
      },
    });
    expect(seen).toBe(
      "https://kv.main.fastnear.com/v0/latest/dev.everything.near/dev.everything.near/" +
        "apps%2Fdev.everything.near%2Feverything.dev%2Fmanifest.json".replace(/\s/g, ""),
    );
  });
});

describe("pointer plane derives through the key model", () => {
  const accountId = "a.near";
  const gatewayId = "app.dev";
  const ref = compositionRefOf({ accountId, gatewayId });

  it("getManifestKey is byte-identical to keyPathOf's manifest key", () => {
    expect(getManifestKey(accountId, gatewayId)).toBe(keyPathOf({ kind: "manifest", ref }));
    expect(getManifestKey(accountId, gatewayId)).toBe("apps/a.near/app.dev/manifest.json");
  });

  it("getVersionKey is byte-identical to keyPathOf's version key", () => {
    const version = "2.0.0-rc.14";
    expect(getVersionKey(accountId, gatewayId, version)).toBe(
      keyPathOf({ kind: "version", ref, version }),
    );
    expect(getVersionKey(accountId, gatewayId, version)).toBe(
      "apps/a.near/app.dev/versions/2.0.0-rc.14.json",
    );
  });

  it("deployAuditKeyOf is byte-identical to keyPathOf's deployRecord key", () => {
    const publishedAt = "2026-12-03T19:00:00.000Z";
    expect(deployAuditKeyOf(accountId, gatewayId, publishedAt)).toBe(
      keyPathOf({
        kind: "deployRecord",
        ref,
        ts: deployRecordTsOf(publishedAt),
      }),
    );
  });

  it("the appMetadata key pins the meta.json wire form", () => {
    expect(keyPathOf({ kind: "appMetadata", ref })).toBe("apps/a.near/app.dev/meta.json");
  });

  it("versionsPrefixOf yields the trailing-slash prefix", () => {
    expect(versionsPrefixOf(ref)).toBe("apps/a.near/app.dev/versions/");
  });

  it("the discovery key pins the index/ wire form", () => {
    expect(keyPathOf({ kind: "discovery", ref })).toBe("index/a.near/app.dev.json");
  });

  it("the type keys pin the types/ wire form: an immutable record per minor, a tag per major", () => {
    expect(keyPathOf({ kind: "typeRecord", ref, name: "profile", major: 1, minor: 3 })).toBe(
      "types/a.near/app.dev/profile/1.3.json",
    );
    expect(keyPathOf({ kind: "typeTag", ref, name: "profile", major: 1 })).toBe(
      "types/a.near/app.dev/profile/1.json",
    );
  });
});
