import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { applyRuntimeIdentity, resolveRuntimeIdentity } from "../../src/services/deploy/identity";

const pendingCleanup: string[] = [];
afterAll(() => {
  while (pendingCleanup.length > 0) {
    rmSync(pendingCleanup.pop()!, { recursive: true, force: true });
  }
});

const sessionDirWithLogin = (account: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "bos-identity-"));
  pendingCleanup.push(dir);
  mkdirSyncRec(dir, ".bos");
  writeFileSync(
    join(dir, ".bos", "session.json"),
    JSON.stringify({
      version: 1,
      credential: {
        kind: "session",
        apiKey: "k",
        apiKeyId: "id",
        accountId: account,
        label: "t",
        siteUrl: "s",
        createdAt: "c",
        expiresAt: "e",
      },
    }),
  );
  return dir;
};

function mkdirSyncRec(base: string, sub: string) {
  const { mkdirSync } = require("node:fs") as typeof import("node:fs");
  mkdirSync(join(base, sub), { recursive: true });
}

describe("resolveRuntimeIdentity — the one derivation point (#1899)", () => {
  it("authored identity wins and needs no session", () => {
    const identity = resolveRuntimeIdentity({
      config: { account: "me.near", domain: "everything.dev" },
      leafConfig: { account: "me.near", domain: "mine.example" },
      sessionDir: "/nonexistent",
    });
    expect(identity).toMatchObject({
      status: "resolved",
      account: "me.near",
      domain: "mine.example",
      domainSource: "authored",
    });
  });

  it("a domainless child derives <account>.everything.dev from the login account", () => {
    const dir = sessionDirWithLogin("me.near");
    const identity = resolveRuntimeIdentity({
      config: { domain: "everything.dev" },
      leafConfig: {},
      sessionDir: dir,
    });
    expect(identity).toMatchObject({
      status: "resolved",
      account: "me.near",
      domain: "me.near.everything.dev",
      domainSource: "derived",
    });
    expect(identity.status === "resolved" && identity.notice).toContain("author `domain:");
  });

  it("authoring the parent's gateway is honored — tenant children deploy there deliberately", () => {
    const dir = sessionDirWithLogin("me.near");
    const identity = resolveRuntimeIdentity({
      config: { domain: "everything.dev" },
      leafConfig: { domain: "everything.dev" },
      sessionDir: dir,
    });
    expect(identity.status === "resolved" ? identity.domainSource : identity.error).toBe(
      "authored",
    );
  });

  it("no account anywhere refuses with the login remedy", () => {
    const identity = resolveRuntimeIdentity({
      config: {},
      leafConfig: {},
      sessionDir: "/nonexistent",
    });
    expect(identity).toMatchObject({ status: "error" });
    expect(identity.status === "error" && identity.error).toContain("`bos login`");
  });
});

describe("applyRuntimeIdentity — the session view", () => {
  it("a domainless leaf + login derives; the parent's inherited domain does not leak into the lock", () => {
    const dir = sessionDirWithLogin("me.near");
    const session = {
      config: { domain: "everything.dev" },
      rawConfig: {},
      root: dir,
    };
    const applied = applyRuntimeIdentity(session);
    expect("error" in applied).toBe(false);
    if (!("error" in applied)) {
      expect(applied.config.domain).toBe("me.near.everything.dev");
    }
  });

  it("part-built sessions (no leaf config) trust the resolved identity", () => {
    const applied = applyRuntimeIdentity({
      config: { account: "child.near", domain: "child.dev" },
      rawConfig: null,
      root: "/nonexistent",
    });
    expect("error" in applied).toBe(false);
    if (!("error" in applied)) {
      expect(applied.config).toMatchObject({ account: "child.near", domain: "child.dev" });
      expect(applied.notices).toEqual([]);
    }
  });

  it("applies the derived domain onto a copy and carries the notice", () => {
    const dir = sessionDirWithLogin("me.near");
    const session = {
      config: { account: "me.near", domain: "everything.dev" },
      rawConfig: {},
      root: dir,
    };
    const applied = applyRuntimeIdentity(session);
    expect("error" in applied).toBe(false);
    if (!("error" in applied)) {
      expect(applied.config.domain).toBe("me.near.everything.dev");
      expect(applied.notices.length).toBe(1);
      // the session itself is untouched (resolution stays identity-free)
      expect(session.config.domain).toBe("everything.dev");
    }
  });

  it("refuses without identity, naming the remedies", () => {
    const applied = applyRuntimeIdentity({ config: {}, rawConfig: null, root: "/nonexistent" });
    expect("error" in applied && applied.error).toContain("`bos login`");
  });
});
