import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import {
  BACKCOMPAT_PIN_PATH,
  pinGate,
  readBackcompatPin,
  StalePinError,
} from "./backcompat-window.mjs";

const roots = [];

const originalFetch = globalThis.fetch;

function fixture({ release } = {}) {
  const root = mkdtempSync(join(tmpdir(), "backcompat-gate-"));
  roots.push(root);
  const pinPath = join(root, BACKCOMPAT_PIN_PATH);
  if (release !== undefined) {
    mkdirSync(join(root, "tests", "regression"), { recursive: true });
    writeFileSync(pinPath, JSON.stringify({ release }));
  }
  return { root, pinPath };
}

function serveRecord(record, status = 200) {
  globalThis.fetch = async () => {
    const body =
      status === 200 ? { entries: [{ value: JSON.stringify(record) }] } : { entries: [] };
    return new Response(JSON.stringify(body), { status });
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

void test("readBackcompatPin returns the pinned release", () => {
  const { pinPath } = fixture({ release: "2.0.0-rc.49" });
  assert.equal(readBackcompatPin(pinPath), "2.0.0-rc.49");
});

void test("readBackcompatPin fails loud when the pin file is missing", () => {
  const { pinPath } = fixture();
  assert.throws(
    () => readBackcompatPin(pinPath),
    (error) => error instanceof StalePinError && /pin file missing/.test(error.message),
  );
});

void test("readBackcompatPin fails loud when the pin file is malformed", () => {
  const { pinPath } = fixture();
  mkdirSync(dirname(pinPath), { recursive: true });
  writeFileSync(pinPath, "{ not json");
  assert.throws(
    () => readBackcompatPin(pinPath),
    (error) => error instanceof StalePinError && /unreadable/.test(error.message),
  );
});

void test("the pin gate fails loud when the pin lags the workspace framework", async () => {
  const { pinPath } = fixture({ release: "2.0.0-rc.48" });
  await assert.rejects(
    () => pinGate("2.0.0-rc.49", pinPath),
    (error) =>
      error instanceof StalePinError &&
      /pinned release 2\.0\.0-rc\.48 but the workspace framework is 2\.0\.0-rc\.49/.test(
        error.message,
      ) &&
      /bump/.test(error.message),
  );
});

void test("the pin gate fails loud when the pinned record predates the remote map", async () => {
  const { pinPath } = fixture({ release: "2.0.0-rc.49" });
  serveRecord({ frameworkVersion: "2.0.0-rc.49" });
  await assert.rejects(
    () => pinGate("2.0.0-rc.49", pinPath),
    (error) => error instanceof StalePinError && /no remote map/.test(error.message),
  );
});

void test("the pin gate reports the serving pinned record", async () => {
  const { pinPath } = fixture({ release: "2.0.0-rc.49" });
  serveRecord({
    frameworkVersion: "2.0.0-rc.49",
    remotes: { "app.ui": { base: "https://cdn.test/ui/" } },
  });
  const pin = await pinGate("2.0.0-rc.49", pinPath);
  assert.deepEqual(
    { release: pin.release, frameworkVersion: pin.frameworkVersion, remoteCount: pin.remoteCount },
    { release: "2.0.0-rc.49", frameworkVersion: "2.0.0-rc.49", remoteCount: 1 },
  );
  assert.equal(pin.undetermined, undefined);
});

void test("a registry outage leaves the pin undetermined instead of failing the leg", async () => {
  const { pinPath } = fixture({ release: "2.0.0-rc.49" });
  globalThis.fetch = async () => new Response("unreachable", { status: 503 });
  const pin = await pinGate("2.0.0-rc.49", pinPath);
  assert.equal(pin.undetermined, true);
  assert.match(pin.reason, /HTTP 503/);
});
