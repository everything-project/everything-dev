import { Effect } from "effect";
import { computeSri, ProvenanceUnknown } from "every-plugin/integrity";
import { vi } from "vitest";

/**
 * The one fixture for the SSR spine's entry-fetch seam: a body-map fetch
 * mock plus the constants both integration specs serve through it. One
 * shared seed module — not one helper per spec (coding standards,
 * Unnecessary tests).
 */
export const ENTRY_BODY_A = 'globalThis.__entryA = "honest";';
export const ENTRY_BODY_B = 'globalThis.__entryB = "honest";';
export const DIGEST_A = computeSri(ENTRY_BODY_A);
export const DIGEST_B = computeSri(ENTRY_BODY_B);
export const URL_A = "https://cdn.example.com/ui-ssr/remoteEntry.server.aaa.js";
export const URL_B = "https://cdn.example.com/ui-ssr/remoteEntry.server.bbb.js";

export const entryFixture = (initialBodies: Record<string, string> = {}) => {
  const bodies = new Map<string, string>(Object.entries(initialBodies));
  const entryFetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = bodies.get(url);
    if (body === undefined) throw new Error(`no fixture body for ${url}`);
    return new Response(body, { status: 200, headers: { "content-type": "text/javascript" } });
  });
  return { bodies, entryFetchMock };
};

/** The spine's `VerifiedFetchService` over the fixture's fetch mock — an
 * origin failure is `ProvenanceUnknown`, exactly like production. */
export const fakeVerifiedFetchFor = (
  entryFetchMock: (input: string | URL | Request) => Promise<Response>,
) => ({
  fetch: (url: string) =>
    Effect.tryPromise({
      try: () => entryFetchMock(url),
      catch: (cause) => new ProvenanceUnknown({ url, cause }),
    }),
});
