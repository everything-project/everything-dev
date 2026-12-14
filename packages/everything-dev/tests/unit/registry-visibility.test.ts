import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseGhcrImageRef,
  probeAnonymousPull,
} from "../../src/services/deploy/registry-visibility";

describe("parseGhcrImageRef", () => {
  it("parses a digest-pinned ref", () => {
    expect(parseGhcrImageRef("ghcr.io/everything-project/everything-dev@sha256:abc")).toEqual({
      owner: "everything-project",
      name: "everything-dev",
      reference: "sha256:abc",
    });
  });

  it("parses a tagged ref", () => {
    expect(parseGhcrImageRef("ghcr.io/org/name:v1.2.3")).toEqual({
      owner: "org",
      name: "name",
      reference: "v1.2.3",
    });
  });

  it("defaults a bare ref to latest", () => {
    expect(parseGhcrImageRef("ghcr.io/org/name")).toEqual({
      owner: "org",
      name: "name",
      reference: "latest",
    });
  });

  it("returns undefined for other registries and malformed refs", () => {
    expect(parseGhcrImageRef("docker.io/library/node:24")).toBeUndefined();
    expect(parseGhcrImageRef("ghcr.io/only-owner")).toBeUndefined();
    expect(parseGhcrImageRef("registry.example.com/org/name:1")).toBeUndefined();
  });
});

describe("probeAnonymousPull", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(
    manifestStatus: number,
    tokenPayload: Record<string, unknown> = { token: "anon-token" },
  ) {
    const calls: Array<{ url: string; auth?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("https://ghcr.io/token")) {
          calls.push({ url });
          return new Response(JSON.stringify(tokenPayload), { status: 200 });
        }
        calls.push({
          url,
          auth: (init?.headers as Record<string, string> | undefined)?.Authorization,
        });
        return new Response(null, { status: manifestStatus });
      }),
    );
    return calls;
  }

  it("pullable: the manifest serves with the anonymous token", async () => {
    const calls = stubFetch(200);
    const visibility = await probeAnonymousPull(
      "ghcr.io/everything-project/everything-dev@sha256:abc",
    );
    expect(visibility).toEqual({ kind: "pullable" });
    expect(calls[1]?.auth).toBe("Bearer anon-token");
  });

  it("private: an empty anonymous token grant denies the manifest read", async () => {
    const calls = stubFetch(403, { token: "" });
    const visibility = await probeAnonymousPull("ghcr.io/org/private@sha256:abc");
    expect(visibility.kind).toBe("private");
    expect(calls[1]?.auth).toBeUndefined();
  });

  it("private: a 401 manifest read is the same refusal", async () => {
    stubFetch(401);
    expect((await probeAnonymousPull("ghcr.io/org/private:latest")).kind).toBe("private");
  });

  it("absent: a 404 means nothing serves at the ref", async () => {
    stubFetch(404);
    const visibility = await probeAnonymousPull("ghcr.io/org/missing:latest");
    expect(visibility.kind).toBe("absent");
  });

  it("unverifiable: an unexpected status never blocks", async () => {
    stubFetch(500);
    const visibility = await probeAnonymousPull("ghcr.io/org/name:latest");
    expect(visibility.kind).toBe("unverifiable");
  });

  it("unverifiable: a network failure never blocks", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const visibility = await probeAnonymousPull("ghcr.io/org/name:latest");
    expect(visibility.kind).toBe("unverifiable");
  });
});
