import { createInstance } from "@module-federation/enhanced/runtime";
import { setGlobalFederationInstance } from "@module-federation/runtime-core";
import { afterEach, describe, expect, it } from "vitest";

/**
 * Plan 124 step 0's #5006 verification artifact: on MF 2.9.7's node path a
 * REJECTED entry fetch leaves no key in `__GLOBAL_LOADING_REMOTE_ENTRY__`
 * (the fix since 2.9.1 — the slot never even engages on the failure path),
 * so the manual `purgeRemoteEntryCache` scrub was dead weight and is
 * deleted. This repro guards the property across future MF bumps: if a
 * version ever lingers a failed key, the scrub comes back with this test
 * as its justification.
 */

const loadingSlot = (): Record<string, unknown> | undefined =>
  (globalThis as Record<string, unknown>).__GLOBAL_LOADING_REMOTE_ENTRY__ as
    | Record<string, unknown>
    | undefined;

const keysFor = (fragment: string): string[] =>
  Object.keys(loadingSlot() ?? {}).filter((key) => key.includes(fragment));

afterEach(() => {
  for (const key of keysFor("evict-probe")) delete loadingSlot()![key];
});

describe("#5006 — rejected entry promises never linger in the global slot", () => {
  it("a failed script-type entry fetch leaves no key behind", async () => {
    const mf = createInstance({ name: "evict-probe", remotes: [], shared: {} });
    setGlobalFederationInstance(mf as never);
    mf.registerRemotes([
      {
        name: "down",
        // port 9 (discard) — connection refused immediately, no network wait
        entry: "https://127.0.0.1:9/evict-probe-entry.js",
        type: "script",
      },
    ]);

    await expect(mf.loadRemote("down/plugin")).rejects.toThrow();

    expect(keysFor("evict-probe-entry.js")).toEqual([]);
  });
});
