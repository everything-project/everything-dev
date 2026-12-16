import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { pinGate, StalePinError } from "./backcompat-window.mjs";

const originalFetch = globalThis.fetch;

const TAG = { schemaVersion: 1, version: "2.0.0-rc.49", digest: "abc" };

function serveRegistry({ tag = TAG, record, tagStatus = 200, recordStatus = 200 } = {}) {
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    const isTag = url.includes("manifest.json");
    const status = isTag ? tagStatus : recordStatus;
    const body =
      status === 200
        ? { entries: [{ value: JSON.stringify(isTag ? tag : record) }] }
        : { entries: [] };
    return new Response(JSON.stringify(body), { status });
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

void test("the pin gate resolves the release tag and its record", async () => {
  serveRegistry({
    record: {
      frameworkVersion: "2.0.0-rc.49",
      remotes: { "app.ui": { base: "https://cdn.test/ui/" } },
    },
  });
  const pin = await pinGate();
  assert.deepEqual(
    { release: pin.release, remoteCount: pin.remoteCount },
    { release: "2.0.0-rc.49", remoteCount: 1 },
  );
  assert.equal(pin.undetermined, undefined);
});

void test("no release tag skips the leg — there is no frozen target yet", async () => {
  serveRegistry({ tag: {} });
  const pin = await pinGate();
  assert.equal(pin.undetermined, true);
  assert.match(pin.reason, /no release tag/);
});

void test("an absent release tag skips the leg", async () => {
  serveRegistry({ tagStatus: 404 });
  const pin = await pinGate();
  assert.equal(pin.undetermined, true);
  assert.match(pin.reason, /HTTP 404/);
});

void test("a registry outage skips the leg — a pinned leg cannot fall back to latest", async () => {
  globalThis.fetch = async () => new Response("unreachable", { status: 503 });
  const pin = await pinGate();
  assert.equal(pin.undetermined, true);
  assert.match(pin.reason, /release tag unreachable/);
  assert.match(pin.reason, /HTTP 503/);
});

void test("an unreachable release record skips the leg", async () => {
  serveRegistry({ recordStatus: 503 });
  const pin = await pinGate();
  assert.equal(pin.undetermined, true);
  assert.match(pin.reason, /release record unreachable/);
});

void test("a stranded release record fails loud", async () => {
  serveRegistry({ record: { frameworkVersion: "2.0.0-rc.49" } });
  await assert.rejects(
    () => pinGate(),
    (error) => error instanceof StalePinError && /no remote map/.test(error.message),
  );
});
