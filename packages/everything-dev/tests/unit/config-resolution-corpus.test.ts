import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openResolution, type ResolutionIo } from "../../src/services/resolution/session";

const memoryIo = (
  files: Record<string, string>,
  remote: Record<string, unknown>,
): ResolutionIo => ({
  fetchBosConfig: async (url) => {
    if (!(url in remote)) throw new Error(`No config found for ${url}`);
    return remote[url];
  },
  readFileOrNull: async (path) => files[path] ?? null,
  importModule: async () => {
    throw new Error("importModule must not be reached by the corpus fixtures");
  },
});

const LEAF_REF = "/corpus/authored.json";
const PARENT_REF = "bos://parent.near/parent.dev";

const pinnedSlot = (url: string, name: string) => {
  const entry = `${name}-entry.abc.js`;
  const manifest = {
    version: "8f3ac1d2feedbeef",
    builtAt: "2026-09-30T12:00:00.000Z",
    entry,
    entryIntegrity: `sha384-${"A".repeat(64)}`,
  };
  return {
    slot: {
      production: url,
      digest: {
        manifest: `versions/${entry}.json`,
        integrity: `sha384-${createHash("sha384").update(JSON.stringify(manifest)).digest("base64")}`,
      },
    },
    manifestUrl: `${url}/versions/${entry}.json`,
    manifest,
  };
};

const parentHost = pinnedSlot("https://parent.dev/host", "host");
const parentUi = pinnedSlot("https://parent.dev/ui", "ui");
const parentApi = pinnedSlot("https://parent.dev/api", "api");
const childHost = pinnedSlot("https://child.dev/host", "child-host");
const childUi = pinnedSlot("https://child.dev/ui", "child-ui");
const childApi = pinnedSlot("https://child.dev/api", "child-api");

const stubFetch = vi.fn(async (input: string | URL) => {
  for (const pinned of [parentHost, parentUi, parentApi, childHost, childUi, childApi]) {
    if (String(input) === pinned.manifestUrl) {
      return new Response(JSON.stringify(pinned.manifest), { status: 200 });
    }
  }
  return new Response("nope", { status: 404 });
});

const parentConfig = {
  account: "parent.near",
  domain: "parent.dev",
  title: "Parent composition",
  description: "The extends parent",
  testnet: "parent.testnet.near",
  staging: { domain: "parent.stage.dev" },
  publish: { auth: "key", verification: { publicKey: "ed25519:Base58PublicKey" } },
  cdn: { origin: "https://cdn.parent.dev", upload: "https://upload.parent.dev" },
  repository: "https://github.com/parent/repo",
  app: {
    host: { development: "local:host", ...parentHost.slot },
    ui: { development: "local:ui", ...parentUi.slot },
    api: { development: "local:api", ...parentApi.slot },
  },
};

const childOfParent = {
  extends: PARENT_REF,
  account: "child.near",
  domain: "child.dev",
  app: {
    host: { development: "local:host", production: "" },
    ui: { development: "local:ui", production: "https://child.dev/ui" },
    api: { development: "local:api" },
  },
};

const childPinnedOfParent = {
  extends: PARENT_REF,
  account: "child.near",
  domain: "child.dev",
  app: {
    host: { development: "local:host", ...childHost.slot },
    ui: { development: "local:ui", ...childUi.slot },
    api: { development: "local:api", ...childApi.slot },
  },
};

const richLeaf = {
  account: "rich.near",
  domain: "rich.dev",
  title: "Rich corpus leaf",
  description: "Exercises every authored surface",
  repository: "https://github.com/rich/repo",
  publish: { auth: "custody", sourcePublish: true, verification: "off" as const },
  seed: { version: 3, auth: { ownerAdmin: true }, steps: ["seed/a.mjs", "seed/b.mjs"] },
  starter: "simple" as const,
  ci: { railway: { service: "rich-api" } },
  cdn: { origin: "https://cdn.rich.dev" },
  testnet: "rich.testnet.near",
  staging: { domain: "rich.stage.dev", account: "rich.stage.near" },
  app: {
    host: { development: "local:host", production: "" },
    ui: { development: "local:ui", production: "https://rich.dev/ui" },
    api: {
      development: "local:api",
      variables: { SLOT: "api", nested: { deep: [1, "two", null, { x: true }] } },
      secrets: ["API_SECRET", "SHARED_SECRET"],
      routes: ["/api/*"],
      shared: { react: { version: "19.0.0", singleton: true, eager: true } },
      connectSrc: ["https://rpc.rich.dev"],
      dev: { mode: "full" as const },
      requires: ["auth"],
    },
    auth: {
      production: "https://auth.dev/api",
      variables: { PROVIDER: "child-auth" },
      ui: { development: "local:auth-ui" },
    },
  },
  plugins: {
    votes: {
      production: "https://votes.dev/plugin",
      variables: { FEED_LIMIT: "50" },
      secrets: ["VOTES_SECRET"],
      ui: { production: "https://votes.dev/ui", ssr: "https://votes.dev/ui-ssr" },
    },
    simple: { production: "https://simple.dev/plugin" },
    pinned: {
      production: "https://pinned.dev/plugin",
      digest: { manifest: "versions/abc.json", integrity: "sha384-digest" },
      integrityMap: { "entry.js": "sha384-entry" },
      entryUrl: "https://pinned.dev/plugin/entry.abc.js",
    },
  },
};

const starterObjectLeaf = {
  ...minimalLeafOf(),
  starter: { levels: { simple: { exclude: ["plugins/ai"] } }, exclude: ["docs/old.md"] },
};

function minimalLeafOf() {
  return {
    account: "corpus.near",
    app: {
      host: { development: "local:host", production: "" },
      ui: { development: "local:ui" },
      api: { development: "local:api" },
    },
  };
}

const unknownKeysLeaf = {
  ...minimalLeafOf(),
  ci: { image: "ghcr.io/acme/app:sha-abc", railway: { service: "app" } },
  acount: "typo.near",
};

const unknownPluginKeysLeaf = {
  ...minimalLeafOf(),
  plugins: {
    votes: { production: "https://votes.dev/plugin", retried: "nope" },
  },
};

const strictSeedLeaf = {
  ...minimalLeafOf(),
  seed: { version: 1, steps: ["seed/a.mjs"], unknownStepOption: true },
};

const strictUiLeaf = {
  ...minimalLeafOf(),
  app: { ...minimalLeafOf().app, ui: { development: "local:ui", shared: "retired-key" } },
};

const envExtendsLeaf = {
  extends: { development: "/corpus/dev-parent.json", production: PARENT_REF },
  account: "env.near",
  app: {
    host: { development: "local:dev-host", ...childHost.slot },
    ui: { development: "local:dev-ui", ...childUi.slot },
    api: { development: "local:dev-api", ...childApi.slot },
  },
};

const devParentConfig = {
  account: "dev.parent.near",
  app: {
    host: { development: "local:dev-host", production: "https://dev.parent/host" },
    ui: { development: "local:dev-ui", production: "https://dev.parent/ui" },
    api: { development: "local:dev-api", variables: { SLOT: "dev-parent" } },
  },
};

const nullAuthLeaf = {
  extends: PARENT_REF,
  account: "noauth.near",
  app: { ...childOfParent.app, auth: null },
};

interface CorpusCase {
  name: string;
  files: Record<string, string>;
  remote?: Record<string, unknown>;
  env?: "development" | "production" | "staging";
  path: string;
}

const corpus: CorpusCase[] = [
  {
    name: "minimal leaf",
    files: { [LEAF_REF]: JSON.stringify(minimalLeafOf()) },
    path: LEAF_REF,
  },
  {
    name: "rich leaf — every authored surface",
    files: { [LEAF_REF]: JSON.stringify(richLeaf) },
    path: LEAF_REF,
  },
  {
    name: "extends chain over bos:// (child-wins merge)",
    files: { "/x/child.json": JSON.stringify(childOfParent) },
    remote: { [PARENT_REF]: parentConfig },
    path: "/x/child.json",
  },
  {
    name: "env-specific extends (development)",
    files: {
      [LEAF_REF]: JSON.stringify(envExtendsLeaf),
      "/corpus/dev-parent.json": JSON.stringify(devParentConfig),
    },
    path: LEAF_REF,
  },
  {
    name: "env-specific extends (production picks the bos:// parent)",
    files: { [LEAF_REF]: JSON.stringify(envExtendsLeaf) },
    remote: { [PARENT_REF]: parentConfig },
    path: LEAF_REF,
    env: "production",
  },
  {
    name: "staging maps onto production resolution",
    files: { "/x/child.json": JSON.stringify(childPinnedOfParent) },
    remote: { [PARENT_REF]: parentConfig },
    path: "/x/child.json",
    env: "staging",
  },
  {
    name: "app.auth: null omits the inherited auth slot",
    files: { "/x/noauth.json": JSON.stringify(nullAuthLeaf) },
    remote: {
      [PARENT_REF]: {
        ...parentConfig,
        app: { ...parentConfig.app, auth: { production: "https://auth.dev/api" } },
      },
    },
    path: "/x/noauth.json",
  },
  {
    name: "starter object form",
    files: { [LEAF_REF]: JSON.stringify(starterObjectLeaf) },
    path: LEAF_REF,
  },
  {
    name: "unknown authored keys at the leaf root and in ci",
    files: { [LEAF_REF]: JSON.stringify(unknownKeysLeaf) },
    path: LEAF_REF,
  },
  {
    name: "unknown keys inside a plugin record entry",
    files: { [LEAF_REF]: JSON.stringify(unknownPluginKeysLeaf) },
    path: LEAF_REF,
  },
  {
    name: "upgrade-audit conformant fixture (bos:// parent stubbed)",
    files: {
      [LEAF_REF]: readFileSync(
        "src/services/scaffold/upgrade-audit/fixtures/conformant/bos.config.json",
        "utf-8",
      ),
    },
    remote: {
      "bos://dev.everything.near/everything.dev": {
        account: "dev.everything.near",
        domain: "everything.dev",
        app: {
          host: { development: "local:host", production: "https://everything.dev/host" },
          ui: { development: "local:ui", production: "https://everything.dev/ui" },
          api: { development: "local:api", production: "https://everything.dev/api" },
        },
      },
    },
    path: LEAF_REF,
  },
  {
    name: "upgrade-audit nonconformant fixture (unknown root key strips, report surfaces it)",
    files: {
      [LEAF_REF]: readFileSync(
        "src/services/scaffold/upgrade-audit/fixtures/nonconformant/bos.config.json",
        "utf-8",
      ),
    },
    remote: {
      "bos://dev.everything.near/everything.dev": {
        account: "dev.everything.near",
        domain: "everything.dev",
        app: {
          host: { development: "local:host", production: "https://everything.dev/host" },
          ui: { development: "local:ui", production: "https://everything.dev/ui" },
          api: { development: "local:api", production: "https://everything.dev/api" },
        },
      },
    },
    path: LEAF_REF,
  },
];

const openCase = (case_: CorpusCase) =>
  openResolution({ path: case_.path, env: case_.env }, memoryIo(case_.files, case_.remote ?? {}));

describe("config resolution corpus (#1475 gate)", () => {
  let dir: string;

  beforeEach(() => {
    vi.stubGlobal("fetch", stubFetch);
    dir = mkdtempSync(join(tmpdir(), "bos-corpus-"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const case_ of corpus) {
    it(`resolves: ${case_.name}`, async () => {
      const session = await openCase(case_);

      expect(session).not.toBeNull();
      expect(`${case_.env ?? "development"}\n${JSON.stringify(session?.config)}`).toMatchSnapshot();
      expect(JSON.stringify(session?.runtime)).toMatchSnapshot();
    });

    it(`authored-leaf report: ${case_.name}`, async () => {
      const session = await openCase(case_);
      expect(session?.unknownAuthoredKeys).toMatchSnapshot();
    });
  }

  it("resolved-config file round-trips byte-identically", async () => {
    const { writeResolvedConfig, getResolvedConfigPath, loadGeneratedResolvedConfig } =
      await import("../../src/services/resolution/serialize");
    const session = await openCase(corpus[1]!);
    expect(session).not.toBeNull();
    writeResolvedConfig(dir, session!.config, "production", session!.chain);
    const written = readFileSync(getResolvedConfigPath(dir), "utf-8");
    const loaded = loadGeneratedResolvedConfig(dir);
    expect(loaded).not.toBeNull();
    expect(JSON.stringify(loaded)).toBe(JSON.stringify(session!.config));
    const writtenJson = JSON.parse(written) as { _resolved: { resolvedAt: string } };
    writtenJson._resolved.resolvedAt = "<resolvedAt>";
    expect(JSON.stringify(writtenJson, null, 2)).toMatchSnapshot();
  });

  it("strict subtrees reject unknown authored keys", async () => {
    const seededError = await openCase({
      name: "seed strict",
      files: { [LEAF_REF]: JSON.stringify(strictSeedLeaf) },
      path: LEAF_REF,
    }).then(
      () => "resolved",
      (error: unknown) => String(error),
    );
    const uiError = await openCase({
      name: "ui strict",
      files: { [LEAF_REF]: JSON.stringify(strictUiLeaf) },
      path: LEAF_REF,
    }).then(
      () => "resolved",
      (error: unknown) => String(error),
    );

    expect(seededError).toContain("seed");
    expect(uiError).toContain("ui");
  });
});
