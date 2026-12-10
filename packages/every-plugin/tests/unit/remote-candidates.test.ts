import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { RemoteCandidatesExhausted } from "../../src/runtime/errors";
import { firstLoadable, remoteCandidates } from "../../src/runtime/remote-candidates";

const base = "https://cdn.example/bundles/alice.near/app.example/registry";

describe("remoteCandidates", () => {
  it.each([
    base,
    `${base}/`,
  ])("tries the bare URL %s as mf-manifest.json, then remoteEntry.js beside it", (url) => {
    expect(remoteCandidates(url)).toEqual([`${base}/mf-manifest.json`, `${base}/remoteEntry.js`]);
  });

  it.each([
    `${base}/mf-manifest.json`,
    `${base}/remoteEntry.js`,
    `${base}/versions/0123456789abcdef/remoteEntry.e56602cf15ed4a47.js`,
    `${base}/remoteEntry.js?v=sha384-abc`,
  ])("tries the named file %s as given", (url) => {
    expect(remoteCandidates(url)).toEqual([url]);
  });
});

describe("firstLoadable", () => {
  it("returns the first candidate that loads, trying them in order", async () => {
    const tried: string[] = [];
    const result = await Effect.runPromise(
      firstLoadable(["a", "b", "c"], (url) => {
        tried.push(url);
        return url === "b" ? Effect.succeed("loaded b") : Effect.fail(`no ${url}`);
      }),
    );
    expect(result).toBe("loaded b");
    expect(tried).toEqual(["a", "b"]);
  });

  it("passes a single candidate's failure through unchanged", async () => {
    const failure = new Error("no a");
    const error = await Effect.runPromise(
      Effect.flip(firstLoadable(["a"], () => Effect.fail(failure))),
    );
    expect(error).toBe(failure);
  });

  it("fails once, naming every candidate and keeping every cause", async () => {
    const manifestMissing = new Error("manifest 404");
    const entryMissing = new Error("remoteEntry 404");
    const error = await Effect.runPromise(
      Effect.flip(
        firstLoadable(remoteCandidates(base), (url) =>
          Effect.fail(url.endsWith(".json") ? manifestMissing : entryMissing),
        ),
      ),
    );
    expect(error).toBeInstanceOf(RemoteCandidatesExhausted);
    expect(error.message).toContain(`${base}/mf-manifest.json (manifest 404)`);
    expect(error.message).toContain(`${base}/remoteEntry.js (remoteEntry 404)`);
    expect((error as RemoteCandidatesExhausted).causes).toEqual([manifestMissing, entryMissing]);
    expect((error as RemoteCandidatesExhausted).cause).toBe(entryMissing);
    expect(
      new RemoteCandidatesExhausted({
        candidates: ["a", "b"],
        causes: [manifestMissing, new Error("")],
        cause: undefined,
      }).message,
    ).toBe("Could not load the remote from any of: a (manifest 404), b");
  });
});
