import { createHash } from "node:crypto";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { asDigest, fetchAndCheck } from "../../src/integrity";

const sriOf = (content: string): string =>
  `sha384-${createHash("sha384").update(content).digest("base64")}`;

const BODY = "the distributed bytes";
const URL = "https://cdn.test/a.test/g.test/ui/remoteEntry.abc.js";

const serving =
  (body: string, status = 200) =>
  async () =>
    new Response(body, { status });

const check = (fetchImpl: (url: string) => Promise<Response>, expected = sriOf(BODY)) =>
  Effect.runPromise(fetchAndCheck(fetchImpl, URL, asDigest(expected)));

const checkError = (fetchImpl: (url: string) => Promise<Response>, expected = sriOf(BODY)) =>
  Effect.runPromise(Effect.flip(fetchAndCheck(fetchImpl, URL, asDigest(expected))));

describe("fetchAndCheck", () => {
  it("returns the fetched bytes when the served digest matches the pin", async () => {
    const bytes = await check(serving(BODY));
    expect(new TextDecoder().decode(bytes)).toBe(BODY);
  });

  it("fails with IntegrityMismatch naming expected and actual", async () => {
    const expected = sriOf("tampered bytes");
    const error = await checkError(serving(BODY), expected);
    expect(error).toMatchObject({
      _tag: "IntegrityMismatch",
      url: URL,
      expected,
      actual: sriOf(BODY),
    });
  });

  it("maps a network failure to ProvenanceUnknown with the cause", async () => {
    const error = await checkError(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(error).toMatchObject({ _tag: "ProvenanceUnknown", url: URL });
    expect(error._tag === "ProvenanceUnknown" && error.cause).toBeInstanceOf(Error);
    expect(error._tag === "ProvenanceUnknown" && error.status).toBeUndefined();
  });

  it("maps a non-ok status to ProvenanceUnknown carrying the status", async () => {
    const error = await checkError(serving("gone", 404));
    expect(error).toMatchObject({ _tag: "ProvenanceUnknown", status: 404 });
  });
});
