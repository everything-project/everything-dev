import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRemoteKeys, remoteKeyEntries } from "../../src/services/registry/remote-keys";

const REF = "bos://dev.everything.near/everything.dev";
const key = (path: string) => `apps/dev.everything.near/everything.dev/remotes/${path}.json`;

describe("a publish writes one key per remote, and deletes the ones it drops (#1444)", () => {
  it("writes each app and plugin entry as authored, with no key for a ui sub-remote", () => {
    const registry = {
      extends: "bos://a.near/base.dev#plugins.registry",
      ui: { production: "https://registry-ui.example" },
    };
    const entries = remoteKeyEntries(REF, {
      app: { host: { production: "https://host.example" } },
      plugins: { registry, "a.ui": "bos://a.near/base.dev" },
    });
    expect(entries).toEqual({
      [key("app/host")]: JSON.stringify({ production: "https://host.example" }),
      [key("plugins/registry")]: JSON.stringify(registry),
      [key("plugins/a.ui")]: JSON.stringify("bos://a.near/base.dev"),
    });
  });

  it("deletes every existing remote key the publish does not rewrite", () => {
    const entries = remoteKeyEntries(
      REF,
      { plugins: { kept: { production: "https://kept.example" } } },
      [key("plugins/kept"), key("plugins/dropped")],
    );
    expect(entries).toEqual({
      [key("plugins/kept")]: JSON.stringify({ production: "https://kept.example" }),
      [key("plugins/dropped")]: null,
    });
  });
});

describe("the listing finds only the remote keys a publish wrote (#1444)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists every page under remotes/, keeping only live keys a publish writes", async () => {
    const bodies: unknown[] = [];
    const pages = [
      {
        entries: [
          { key: key("plugins/live"), value: "{}" },
          { key: key("plugins/deleted"), value: null },
          {
            key: "apps/dev.everything.near/everything.dev/remotes/team/bos.config.json",
            value: "{}",
          },
          { key: key("plugins/live/ui"), value: "{}" },
        ],
        page_token: "p2",
      },
      { entries: [{ key: key("app/host"), value: "{}" }], page_token: null },
    ];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(pages[bodies.length - 1]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    await expect(fetchRemoteKeys(REF)).resolves.toEqual([key("plugins/live"), key("app/host")]);
    expect(bodies).toEqual([
      { limit: 200, key_prefix: "apps/dev.everything.near/everything.dev/remotes/" },
      {
        limit: 200,
        key_prefix: "apps/dev.everything.near/everything.dev/remotes/",
        page_token: "p2",
      },
    ]);
  });
});
