import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCounts, legacyHandlers } from "../../../scripts/effect-handler-guard.mjs";

const route = (body) => `
import { os } from "@orpc/server";
export const builder = os;
export const router = {
  thing: builder.thing.${body},
};
`;

test("flags a plain async arrow handed to .handler", () => {
  const { error, hits } = legacyHandlers(route("handler(async ({ input }) => ({ ok: input }))"));
  assert.equal(error, null);
  assert.deepEqual(hits, [{ line: 5 }]);
});

test("flags a plain sync arrow too — the convention is generator-shaped handlers", () => {
  const { error, hits } = legacyHandlers(route("handler(() => ({ ok: true }))"));
  assert.equal(error, null);
  assert.equal(hits.length, 1);
});

test("accepts an Effect-native generator handler", () => {
  const { error, hits } = legacyHandlers(route("effect(function* () { return { ok: true }; })"));
  assert.equal(error, null);
  assert.deepEqual(hits, []);
});

test("accepts a streaming async generator handler", () => {
  const { error, hits } = legacyHandlers(
    route("handler(async function* ({ signal }) { yield { ok: true }; })"),
  );
  assert.equal(error, null);
  assert.deepEqual(hits, []);
});

test("ignores calls that only pass through an existing handler (auth.handler(req))", () => {
  const source = `
const auth = { handler: (req) => req };
const served = auth.handler(new Request("https://example.com"));
`;
  const { error, hits } = legacyHandlers(source);
  assert.equal(error, null);
  assert.deepEqual(hits, []);
});

test("counts each legacy handler in a file", () => {
  const source = `
export const router = {
  a: builder.a.handler(async () => 1),
  b: builder.b.handler(async () => 2),
  c: builder.c.effect(function* () { return 3; }),
  d: builder.d.handler(async function* () { yield 4; }),
};
`;
  const { hits } = legacyHandlers(source);
  assert.equal(hits.length, 2);
});

test("evaluateCounts fails growth and new files, reports pruned entries", () => {
  const baseline = { "a.ts": 2, "b.ts": 5 };
  const verdict = evaluateCounts(baseline, { "a.ts": 3, "b.ts": 5, "new.ts": 1 });
  assert.deepEqual(verdict.over, [{ file: "a.ts", count: 3, budget: 2 }]);
  assert.deepEqual(verdict.added, [{ file: "new.ts", count: 1 }]);
  assert.deepEqual(verdict.gone, []);

  const shrunk = evaluateCounts(baseline, { "a.ts": 1 });
  assert.deepEqual(shrunk.over, []);
  assert.deepEqual(shrunk.added, []);
  assert.deepEqual(shrunk.gone, ["b.ts"]);
});
