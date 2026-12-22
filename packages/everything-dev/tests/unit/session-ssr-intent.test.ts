import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  remoteUiCsrNotice,
  sessionSsrEnabled,
  sessionSsrIntent,
} from "../../src/services/dev/boot";
import { buildServiceDescriptorMap } from "../../src/services/dev/service-descriptor";
import {
  planStaticSlots,
  staticSlotEnvOf,
  withStaticSlots,
} from "../../src/services/dev/static-slots";
import type { RuntimeConfig } from "../../src/types";

const buildAppliedMap = (config: RuntimeConfig, options: { ssr: boolean }) =>
  withStaticSlots(
    buildServiceDescriptorMap(config, options),
    planStaticSlots(config, staticSlotEnvOf()),
    { ssr: options.ssr },
  ).descriptors;

const ssrIntent = (uiSource: "local" | "remote", ssr: boolean | undefined) =>
  sessionSsrIntent(uiSource, ssr);

const devConfig = (uiSource: "local" | "remote"): RuntimeConfig =>
  ({
    env: "development",
    account: "test.near",
    networkId: "mainnet",
    host: { name: "host", url: "http://localhost:3000", entry: "", source: "local" },
    ui: { name: "ui", url: "http://localhost:3003", entry: "", source: uiSource },
    api: { name: "api", url: "http://localhost:3001", entry: "", source: "local" },
  }) as unknown as RuntimeConfig;

describe("sessionSsrIntent (plan 078 phase 2 — supervisor-owned SSR intent)", () => {
  it("ui-local sessions intend SSR by default — the container is local whenever ui is, any backend mix", () => {
    expect(ssrIntent("local", undefined)).toBe(true);
  });

  it("remote ui sessions intend CSR — production's own fallback for unpinned remotes", () => {
    expect(ssrIntent("remote", undefined)).toBe(false);
  });

  it("--no-ssr is the hard opt-out — a ui-local session goes web-only", () => {
    expect(ssrIntent("local", false)).toBe(false);
    expect(ssrIntent("remote", false)).toBe(false);
  });

  it("--ssr is a compat no-op — intent stays computed from the stack shape", () => {
    expect(ssrIntent("local", true)).toBe(true);
    expect(ssrIntent("remote", true)).toBe(false);
  });
});

describe("descriptor intent wiring", () => {
  it("an ssr-intent session stamps the build wire on every ui-building child and the intent wire on the host", () => {
    const map = buildServiceDescriptorMap(devConfig("local"), { ssr: true });

    expect(map.get("ui")?.ssr).toBe(true);
    expect(map.get("ui")?.env).toEqual({ BOS_UI_SSR_BUILD: "1" });
    expect(map.get("host")?.env).toEqual({
      NODE_OPTIONS: "--conditions=development",
      BOS_DEV_SSR_INTENT: "1",
      BOS_DEV_ERROR_INGEST: "1",
    });
  });

  it("a web-only session clears the wires explicitly — no ambient inherit", () => {
    const map = buildServiceDescriptorMap(devConfig("local"), { ssr: false });

    expect(map.get("ui")?.ssr).toBe(false);
    expect(map.get("ui")?.env).toEqual({ BOS_UI_SSR_BUILD: "0" });
    expect(map.get("host")?.env).toEqual({
      NODE_OPTIONS: "--conditions=development",
      BOS_DEV_SSR_INTENT: "0",
      BOS_DEV_ERROR_INGEST: "1",
    });
    expect(map.get("api")?.env).toBeUndefined();
  });

  it("standalone plugin-ui children carry the build wire in both directions", () => {
    const withPluginUi = {
      ...devConfig("local"),
      plugins: {
        votes: {
          name: "votes",
          url: "http://localhost:3010",
          entry: "",
          source: "local",
          localPath: "plugins/votes",
          ui: {
            name: "votes-ui",
            url: "http://localhost:3011",
            entry: "",
            source: "local",
            localPath: "plugins/votes/ui",
          },
        },
      },
    } as unknown as RuntimeConfig;

    const ssr = buildServiceDescriptorMap(withPluginUi, { ssr: true });
    expect(ssr.get("plugin-ui:votes")?.env).toEqual({ BOS_UI_SSR_BUILD: "1" });

    const csr = buildServiceDescriptorMap(withPluginUi, { ssr: false });
    expect(csr.get("plugin-ui:votes")?.env).toEqual({ BOS_UI_SSR_BUILD: "0" });
  });
});

describe("remoteUiCsrNotice (plan 078 phase 3 — the remote-ui CSR startup notice)", () => {
  it("an unpinned remote ui announces the CSR shell — production parity and the --no-ssr opt-out in one line", () => {
    const notice = remoteUiCsrNotice({ source: "remote" });
    expect(notice).toContain("client-side");
    expect(notice).toContain("unpinned remotes");
    expect(notice).toContain("--no-ssr");
    expect(notice?.split("\n")).toHaveLength(1);
  });

  it("a pinned remote ui announces nothing — the pin's published ssr build serves the document", () => {
    expect(
      remoteUiCsrNotice({
        source: "remote",
        ssrEntryUrl: "https://cdn/ui/ssr/remoteEntry.server.abc.js",
        ssrIntegrity: "sha384-entry-pin",
      }),
    ).toBeNull();
    expect(remoteUiCsrNotice({ source: "remote", ssrUrl: "https://cdn/ui/ssr/" })).toBeNull();
  });

  it("a ui-local session announces nothing — SSR is the default and needs no notice", () => {
    expect(remoteUiCsrNotice({ source: "local" })).toBeNull();
  });
});

describe("sessionSsrEnabled (plan 095 — per-source intent, no orphan waits)", () => {
  it("a parent SSR pin intends SSR even with a remote core ui — the #1345 child shape", () => {
    expect(sessionSsrEnabled("remote", undefined, { ssrUrl: "https://cdn/ui/ssr/" })).toBe(true);
  });

  it("a pin-derived ssrEntryUrl with integrity intends SSR — the forced-remote pin shape (backcompat plane)", () => {
    expect(
      sessionSsrEnabled("remote", undefined, {
        ssrEntryUrl: "https://cdn/ui/ssr/remoteEntry.server.abc.js",
        ssrIntegrity: "sha384-entry-pin",
      }),
    ).toBe(true);
  });

  it("an ssrEntryUrl without integrity is not a pin — the host refuses unverified SSR entries", () => {
    expect(
      sessionSsrEnabled("remote", undefined, {
        ssrEntryUrl: "https://cdn/ui/ssr/remoteEntry.server.abc.js",
      }),
    ).toBe(false);
  });

  it("remote core ui without a pin and without the flag stays CSR", () => {
    expect(sessionSsrEnabled("remote", undefined, undefined)).toBe(false);
    expect(sessionSsrEnabled("remote", undefined, {})).toBe(false);
  });

  it("--no-ssr is the hard opt-out for every source — a pin present does not override it", () => {
    expect(sessionSsrEnabled("local", false, undefined)).toBe(false);
    expect(sessionSsrEnabled("remote", false, { ssrUrl: "https://cdn/ui/ssr/" })).toBe(false);
    expect(
      sessionSsrEnabled("remote", false, {
        ssrEntryUrl: "https://cdn/ui/ssr/remoteEntry.server.abc.js",
        ssrIntegrity: "sha384-entry-pin",
      }),
    ).toBe(false);
  });

  it("ui-local sessions are unchanged from plan 078 — SSR by default, --ssr a no-op", () => {
    expect(sessionSsrEnabled("local", undefined, undefined)).toBe(true);
    expect(sessionSsrEnabled("local", true, undefined)).toBe(true);
  });
});

describe("descriptor intent matrix (#1345 — remote core ui, local plugin ui)", () => {
  const tmpRoots: string[] = [];

  afterAll(async () => {
    const { rm } = await import("node:fs/promises");
    await Promise.all(tmpRoots.map((root) => rm(root, { recursive: true, force: true })));
  });

  const makeFolderFormUi = async (): Promise<string> => {
    const root = await mkdtemp(path.join(tmpdir(), "ssr-intent-plugin-ui-"));
    tmpRoots.push(root);
    await mkdir(path.join(root, "src", "routes"), { recursive: true });
    await writeFile(path.join(root, "src", "routes", "index.tsx"), "export default 1");
    return root;
  };

  const remoteCoreUiWithPlugin = (uiLocalPath: string): RuntimeConfig =>
    ({
      env: "development",
      account: "child.near",
      networkId: "mainnet",
      host: { name: "host", url: "http://localhost:3000", entry: "", source: "local" },
      ui: {
        name: "ui",
        url: "https://cdn.example.test/ui/",
        entry: "/mf-manifest.json",
        source: "remote",
      },
      api: { name: "api", url: "http://localhost:3001", entry: "", source: "local" },
      plugins: {
        counter: {
          name: "counter",
          url: "http://localhost:3010",
          entry: "",
          source: "local",
          localPath: "plugins/counter",
          ui: {
            name: "counter-ui",
            url: "http://localhost:3011",
            entry: "",
            source: "local",
            localPath: uiLocalPath,
            port: 3011,
          },
        },
      },
    }) as unknown as RuntimeConfig;

  it("pin present (the base's published ssr) → the plugin ui builds its node env and the intent rides the host", async () => {
    const uiPath = await makeFolderFormUi();
    const map = buildAppliedMap(remoteCoreUiWithPlugin(uiPath), { ssr: true });

    expect(map.get("plugin:counter")?.env).toEqual({
      BOS_UI_PORT: "3011",
      BOS_UI_SSR_BUILD: "1",
      BOS_DEV_STATIC: "1",
    });
    expect(map.get("host")?.env?.BOS_DEV_SSR_INTENT).toBe("1");
  });

  it("no pin and no flag → the plugin ui gets the explicit off wire (BOS_UI_SSR_BUILD=0)", async () => {
    const uiPath = await makeFolderFormUi();
    const map = buildAppliedMap(remoteCoreUiWithPlugin(uiPath), { ssr: false });

    expect(map.get("plugin:counter")?.env).toEqual({
      BOS_UI_PORT: "3011",
      BOS_UI_SSR_BUILD: "0",
      BOS_DEV_STATIC: "1",
    });
    expect(map.get("host")?.env?.BOS_DEV_SSR_INTENT).toBe("0");
  });
});
