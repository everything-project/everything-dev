import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  digestOfLockfile,
  LOCKFILE_NAME,
  lockfileOf,
  lockfilePath,
  lockfilePointerDigest,
  parseLockfile,
  serializeLockfile,
  type TypeLockPin,
  writeLockfile,
  writeLockfileSync,
} from "../../src/services/lockfile/schema";
import { pointerDigest } from "../../src/services/registry/digest";
import { decodeBosConfig } from "../../src/services/resolution/parse";
import { typePinDrift } from "../../src/services/schema-artifacts/pins";

/**
 * Golden wire tests for the composition lockfile (ADR 0042, ticket 01): the
 * lockfile's pointerDigest IS the pointer digest of the frozen config
 * (`lockfileOf` ≡ `pointerDigest`), and it recomputes from the stored
 * `remotes` record alone (`lockfilePointerDigest`) because the record is written
 * in walk order — including entries that freeze nothing. Wire ref:
 * `bos.lock.json` at the app root.
 */

const config = decodeBosConfig({
  account: "dev.everything.near",
  domain: "everything.dev",
  app: {
    host: {
      development: "local:host",
      production: "https://cdn/host/",
      digest: { manifest: "versions/aaa.json", integrity: "sha384-host-manifest-sri" },
    },
    ui: {
      development: "local:ui",
      production: "https://cdn/ui/",
      digest: { manifest: "versions/bbb.json", integrity: "sha384-manifest-sri" },
      ssr: "https://cdn/ui/ssr/",
      ssrIntegrity: "sha384-ssr-sri",
    },
    api: {
      development: "local:api",
      production: "https://cdn/api/",
      digest: { manifest: "versions/ccc.json", integrity: "sha384-api-manifest-sri" },
    },
  },
  plugins: {
    votes: "votes",
    auth: {
      name: "@everything-dev/auth-plugin",
      development: "local:plugins/auth",
      production: "https://cdn/auth/",
      digest: { manifest: "versions/ddd.json", integrity: "sha384-auth-manifest-sri" },
      ui: {
        name: "auth-ui",
        development: "local:plugins/auth/ui",
        production: "https://cdn/auth-ui/",
        digest: { manifest: "versions/eee.json", integrity: "sha384-auth-ui-manifest-sri" },
      },
    },
  },
});

const ACCOUNT = "dev.everything.near";
const GATEWAY = "everything.dev";

describe("lockfilePath", () => {
  it("is bos.lock.json at the app root", () => {
    expect(lockfilePath("/apps/citynode")).toBe(path.join("/apps/citynode", LOCKFILE_NAME));
    expect(LOCKFILE_NAME).toBe("bos.lock.json");
  });
});

describe("lockfileOf", () => {
  it("freezes the pointer digest as THE composition identity", () => {
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    expect(lock.pointerDigest).toBe(pointerDigest(config));
  });

  it("recomputes the same pointerDigest from the stored remotes record alone", () => {
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    expect(lockfilePointerDigest(lock)).toBe(lock.pointerDigest);
  });

  it("freezes descriptors and bare plugin refs in walk order", () => {
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    expect(Object.keys(lock.remotes)).toEqual([
      "app.host",
      "app.ui",
      "app.api",
      "plugins.votes",
      "plugins.auth",
      "plugins.auth.ui",
    ]);
    expect(lock.remotes["app.host"]).toEqual({
      kind: "descriptor",
      base: "https://cdn/host/",
      digest: { manifest: "versions/aaa.json", integrity: "sha384-host-manifest-sri" },
    });
    expect(lock.remotes["plugins.votes"]).toEqual({ kind: "pluginRef", ref: "votes" });
  });

  it("records the release when pinned, null when on a channel", () => {
    expect(lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }).release).toBeNull();
    expect(
      lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config, release: "2.0.0-rc.37" }).release,
    ).toBe("2.0.0-rc.37");
  });

  it("carries optional shared-singleton and contract records when provided", () => {
    const lock = lockfileOf({
      account: ACCOUNT,
      gateway: GATEWAY,
      config,
      sharedSingletons: { react: "19.1.0" },
      contracts: { "plugins.auth": "abc123" },
    });
    expect(lock.sharedSingletons).toEqual({ react: "19.1.0" });
    expect(lock.contracts).toEqual({ "plugins.auth": "abc123" });
    expect(
      lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }).sharedSingletons,
    ).toBeUndefined();
  });
});

describe("round-trip", () => {
  it("survives serialize/parse with the pointerDigest recomputable", () => {
    const lock = lockfileOf({
      account: ACCOUNT,
      gateway: GATEWAY,
      config,
      release: "2.0.0-rc.37",
      sharedSingletons: { react: "19.1.0" },
    });
    const restored = parseLockfile(serializeLockfile(lock));
    expect(restored).toEqual(lock);
    expect(lockfilePointerDigest(restored)).toBe(lock.pointerDigest);
  });

  it("detects a hand-edited pointerDigest — parse accepts the shape, the recomputation refuses it", () => {
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    const tampered = { ...lock, pointerDigest: "0".repeat(16) };
    expect(parseLockfile(serializeLockfile(tampered))).toEqual(tampered);
    expect(lockfilePointerDigest(tampered)).not.toBe(tampered.pointerDigest);
  });

  it("rejects unknown top-level keys — the lockfile is derived, never extended by hand", () => {
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    expect(() => parseLockfile(serializeLockfile({ ...lock, note: "hand-edited" }))).toThrow();
  });

  it("reads the pre-rename `runtimeRef` field and normalizes it to `compositionRef`", () => {
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    const legacy = serializeLockfile(lock).replace(
      `"compositionRef": "bos://${ACCOUNT}/${GATEWAY}"`,
      `"runtimeRef": "bos://${ACCOUNT}/${GATEWAY}"`,
    );
    expect(legacy).toContain("runtimeRef");
    const restored = parseLockfile(legacy);
    expect(restored.compositionRef).toBe(lock.compositionRef);
    expect(lockfilePointerDigest(restored)).toBe(lock.pointerDigest);
  });
});

describe("writeLockfile — the producer seam (ADR 0042 ticket 02)", () => {
  it("writes atomically and reports written→unchanged on the identical re-run", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-write-"));
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    const first = await writeLockfile(lock, dir);
    expect(first.status).toBe("written");
    expect(first.pointerDigest).toBe(lock.pointerDigest);
    const second = await writeLockfile(lock, dir);
    expect(second.status).toBe("unchanged");
    expect(parseLockfile(await readFile(path.join(dir, "bos.lock.json"), "utf8"))).toEqual(lock);
  });

  it("--check passes when the file matches, drifts when missing", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-check-"));
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    const missing = await writeLockfile(lock, dir, { check: true });
    expect(missing.status).toBe("drift");
    expect(missing.drift[0]).toContain("missing");
    await writeLockfile(lock, dir);
    const ok = await writeLockfile(lock, dir, { check: true });
    expect(ok.status).toBe("unchanged");
    expect(ok.drift).toEqual([]);
  });

  it("--check drifts when the frozen composition differs from the resolved one", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-drift-"));
    const stale = lockfileOf({
      account: ACCOUNT,
      gateway: GATEWAY,
      config,
      release: "2.0.0-rc.36",
    });
    const fresh = lockfileOf({
      account: ACCOUNT,
      gateway: GATEWAY,
      config,
      release: "2.0.0-rc.37",
    });
    await writeLockfile(stale, dir);
    const drifted = await writeLockfile(fresh, dir, { check: true });
    expect(drifted.status).toBe("drift");
    expect(drifted.drift.join(" ")).toContain("differs from the resolved composition");
    expect(parseLockfile(await readFile(path.join(dir, "bos.lock.json"), "utf8"))).toEqual(stale);
  });
});

describe("digestOfLockfile + writeLockfileSync — the train's producer seam (ADR 0042 ticket 04)", () => {
  it("digests the serialized bytes deterministically", () => {
    const lock = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    const serialized = serializeLockfile(lock);
    expect(digestOfLockfile(serialized)).toBe(digestOfLockfile(serialized));
    expect(digestOfLockfile(serialized)).toMatch(/^[0-9a-f]{64}$/);
    expect(digestOfLockfile(`${serialized}x`)).not.toBe(digestOfLockfile(serialized));
  });

  it("writes sync (the train is sync-fs) — atomic, parent dirs created", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-sync-"));
    const lock = lockfileOf({
      account: ACCOUNT,
      gateway: GATEWAY,
      config,
      release: "2.0.0-rc.37",
    });
    const target = writeLockfileSync(lock, dir);
    expect(target).toBe(path.join(dir, "bos.lock.json"));
    expect(parseLockfile(await readFile(target, "utf8"))).toEqual(lock);
  });
});

describe("the template sync baseline (ADR 0047)", () => {
  const template = {
    syncedAt: "2026-11-10T00:00:00.000Z",
    files: { ".gitignore": "hash-a", "AGENTS.md": "hash-b" },
  };

  it("round-trips through parse/serialize with the pointer digest untouched", () => {
    const lock = { ...lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }), template };
    const restored = parseLockfile(serializeLockfile(lock));
    expect(restored.template).toEqual(template);
    expect(lockfilePointerDigest(restored)).toBe(lock.pointerDigest);
  });

  it("is never produced by lockfileOf — no producer can stamp it by accident", () => {
    expect("template" in lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config })).toBe(false);
  });

  it("writeLockfile carries the baseline forward — a producer rewrite never drops it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-template-"));
    const seeded = { ...lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }), template };
    await writeLockfile(seeded, dir);
    const recomputed = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    await writeLockfile(recomputed, dir);
    const onDisk = parseLockfile(await readFile(path.join(dir, "bos.lock.json"), "utf8"));
    expect(onDisk.template).toEqual(template);
    expect(onDisk.pointerDigest).toBe(recomputed.pointerDigest);
  });

  it("writeLockfileSync carries it too — the train's persist leg keeps the baseline", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-template-sync-"));
    const seeded = { ...lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }), template };
    writeLockfileSync(seeded, dir);
    writeLockfileSync(lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }), dir);
    expect(parseLockfile(await readFile(path.join(dir, "bos.lock.json"), "utf8")).template).toEqual(
      template,
    );
  });

  it("--check stays unchanged when the only difference is the carried annotation", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-template-check-"));
    const seeded = { ...lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }), template };
    await writeLockfile(seeded, dir);
    const result = await writeLockfile(
      lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }),
      dir,
      {
        check: true,
      },
    );
    expect(result.status).toBe("unchanged");
    expect(result.drift).toEqual([]);
  });

  it("--check ignores the wall clock — a fresh lockfileOf passes against a written file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-clock-"));
    await writeLockfile(lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }), dir);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const recomputed = lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config });
    const result = await writeLockfile(recomputed, dir, { check: true });
    expect(result.status).toBe("unchanged");
    expect(result.drift).toEqual([]);
  });

  it("--check drifts loud on an unparseable file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-corrupt-"));
    await writeFile(path.join(dir, "bos.lock.json"), "{ not json");
    const result = await writeLockfile(
      lockfileOf({ account: ACCOUNT, gateway: GATEWAY, config }),
      dir,
      { check: true },
    );
    expect(result.status).toBe("drift");
    expect(result.drift[0]).toContain("unparseable");
  });
});

describe("the lockfile's type pins", () => {
  const PROFILE = "everything.dev/profile@1";
  const LINK = "everything.dev/link@1";
  const pin = (minor: number): TypeLockPin => ({
    account: ACCOUNT,
    minor,
    integrity: `sha384-${minor}`,
    blockHeight: 100 + minor,
  });
  const at = (types?: Record<string, TypeLockPin>) =>
    lockfileOf({
      account: ACCOUNT,
      gateway: GATEWAY,
      config,
      resolvedAt: "t",
      ...(types ? { types } : {}),
    });

  it("records pins sorted by ID, beside contracts and outside the pointer digest", () => {
    const lock = at({ [PROFILE]: pin(1), [LINK]: pin(0) });
    expect(Object.keys(lock.types ?? {})).toEqual([LINK, PROFILE]);
    expect(lock.pointerDigest).toBe(at().pointerDigest);
    expect(lockfilePointerDigest(lock)).toBe(lock.pointerDigest);
    expect(parseLockfile(serializeLockfile(lock))).toEqual(lock);
  });

  it("leaves a composition without types byte-identical: no key, empty or absent", () => {
    expect(serializeLockfile(at({}))).toBe(serializeLockfile(at()));
    expect(serializeLockfile(at())).not.toContain('"types"');
  });

  it("--check reports the caller's type drift before comparing bytes", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lockfile-types-drift-"));
    await writeLockfile(at({ [PROFILE]: pin(1) }), dir);
    const clean = await writeLockfile(at({ [PROFILE]: pin(1) }), dir, {
      check: true,
      typeDrift: [],
    });
    expect(clean.status).toBe("unchanged");
    const drift = await writeLockfile(at({ [PROFILE]: pin(1) }), dir, {
      check: true,
      typeDrift: ["a drift line"],
    });
    expect(drift).toMatchObject({ status: "drift", drift: ["a drift line"] });
  });

  const OWNER = "dev.everything.near";
  const bindings = [{ account: OWNER, gateway: "everything.dev" }];
  const owned = (minor: number) => ({ ...pin(minor), account: OWNER });
  const fix = "run `bos lock` and commit the result";

  it("names a declared type with no pin", () => {
    expect(typePinDrift([LINK, PROFILE], { [PROFILE]: owned(1) }, bindings)).toEqual([
      `declared but not pinned: ${LINK} — ${fix}`,
    ]);
  });

  it("names a pin whose type is no longer declared", () => {
    expect(typePinDrift([PROFILE], { [PROFILE]: owned(1), [LINK]: owned(0) }, bindings)).toEqual([
      `pinned but no longer declared: ${LINK} — ${fix}`,
    ]);
  });

  it("names a pin whose ID now binds to another account", () => {
    const moved = [{ account: "someone-else.near", gateway: "everything.dev" }];
    expect(typePinDrift([PROFILE], { [PROFILE]: owned(1) }, moved)).toEqual([
      `${PROFILE} now binds to someone-else.near, pinned to ${OWNER} — ${fix}`,
    ]);
  });

  it("names a pin whose ID no longer binds at all, with the reason", () => {
    expect(typePinDrift([PROFILE], { [PROFILE]: owned(1) }, [])).toEqual([
      `${PROFILE}: no composition in scope publishes everything.dev; write it as <account>/${PROFILE} — ${fix}`,
    ]);
  });

  it("tells an unpublished local term to publish before locking", () => {
    expect(
      typePinDrift([LINK, PROFILE], { [PROFILE]: owned(1) }, bindings, new Set([LINK])),
    ).toEqual([`local and not yet published: ${LINK} — run \`bos types publish\`, then ${fix}`]);
  });

  it("is empty when the declared and pinned sets agree under their bindings", () => {
    expect(typePinDrift([PROFILE], { [PROFILE]: owned(1) }, bindings)).toEqual([]);
  });
});
