import { afterEach, describe, expect, it, vi } from "vitest";
import { SharedProvisionError } from "../../src/remote-runtime/errors";
import {
  appShareEntries,
  coreShareEntries,
  HOST_PROVIDED_DEPS,
  processExternalNames,
  uiShareEntries,
} from "../../src/remote-runtime/shared-contract";
import { CORE_SHARED_DEPS, UI_SHARED_DEPS } from "../../src/shared-deps-spec";

const CORE_LOADERS = Object.fromEntries(
  CORE_SHARED_DEPS.map((spec) => [spec.name, () => Promise.resolve({ loaded: spec.name })]),
);

const UI_LOADERS = Object.fromEntries(
  HOST_PROVIDED_DEPS.ui.map((spec) => [spec.name, () => Promise.resolve({ loaded: spec.name })]),
);

describe("HOST_PROVIDED_DEPS — the declared contract, derived never hand-listed", () => {
  it("core is the spec's core list verbatim", () => {
    expect(HOST_PROVIDED_DEPS.core.map((spec) => spec.name)).toEqual(
      CORE_SHARED_DEPS.map((spec) => spec.name),
    );
  });

  it("ui is exactly the critical package-resolution UI shares — tolerant and subpath entries excluded", () => {
    expect(HOST_PROVIDED_DEPS.ui.map((spec) => spec.name)).toEqual([
      "react",
      "react-dom",
      "@orpc/client",
      "@orpc/contract",
      "@tanstack/react-query",
      "@tanstack/react-router",
      "@lingui/core",
      "@lingui/react",
    ]);
    const everyUiName = UI_SHARED_DEPS.map((spec) => spec.name);
    expect(HOST_PROVIDED_DEPS.ui.map((spec) => spec.name)).toEqual(
      everyUiName.filter((name) => name !== "sonner" && !name.startsWith("everything-dev/")),
    );
  });

  it("process names the server-only require-cache singletons", () => {
    expect(processExternalNames).toEqual(["everything-dev/db"]);
  });
});

describe("coreShareEntries", () => {
  it("shapes every core spec into a loader-backed entry", () => {
    const entries = coreShareEntries(CORE_LOADERS);
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry]));
    expect(entries.map((entry) => entry.name)).toEqual(CORE_SHARED_DEPS.map((spec) => spec.name));
    expect(byName.effect?.shareConfig.strictVersion).toBe(true);
    expect(byName.zod?.shareConfig.strictVersion).toBe(false);
    expect(byName.effect?.version).toBeTruthy();
  });

  it("fails loud when the loader table is missing a declared core name", () => {
    const { zod: _dropped, ...partial } = CORE_LOADERS;
    expect(() => coreShareEntries(partial)).toThrow(SharedProvisionError);
  });
});

describe("uiShareEntries", () => {
  it("resolves exact versions for every critical UI share", () => {
    const entries = uiShareEntries(UI_LOADERS);
    expect(entries.map((entry) => entry.name)).toEqual(
      HOST_PROVIDED_DEPS.ui.map((spec) => spec.name),
    );
    for (const entry of entries) {
      expect(entry.version).not.toBe("*");
      expect(entry.shareConfig.strictVersion).toBe(true);
      expect(entry.shareConfig.singleton).toBe(true);
    }
  });
});

describe("uiShareEntries — the host build's stamped record", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const stamp = (record: Record<string, string>) =>
    vi.stubGlobal("__BOS_UI_SHARED_VERSIONS__", record);

  it("prefers the stamped record over runtime resolution — a served bundle cannot resolve from its own location", () => {
    stamp(Object.fromEntries(HOST_PROVIDED_DEPS.ui.map((spec) => [spec.name, "9.9.9-stamp"])));
    const entries = uiShareEntries(UI_LOADERS);
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry]));
    expect(byName.react?.version).toBe("9.9.9-stamp");
    expect(byName["@tanstack/react-router"]?.shareConfig.strictVersion).toBe(true);
  });

  it("fails loud when the stamp is missing a provisioned name (build/spec disagreement)", () => {
    stamp({ react: "19.3.1" });
    expect(() => uiShareEntries(UI_LOADERS)).toThrow(
      new SharedProvisionError({
        plane: "ui",
        dep: "react-dom",
        detail:
          "the host build stamped no version for this share — the host bundle and the shared-dep spec disagree; rebuild the host dist",
      }),
    );
  });

  it("fails loud on an unresolved stamped version — no '*' fallback", () => {
    stamp(
      Object.fromEntries(
        HOST_PROVIDED_DEPS.ui.map((spec) => [spec.name, spec.name === "react" ? "*" : "19.3.1"]),
      ),
    );
    expect(() => uiShareEntries(UI_LOADERS)).toThrow(/declared version "\*" is not resolvable/);
  });
});

describe("appShareEntries", () => {
  it("normalizes authored config into loader-deferring entries", () => {
    const entries = appShareEntries(
      { "some-app-dep": { version: "1.2.3", singleton: true } },
      (name) => Promise.resolve({ loaded: name }),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.name).toBe("some-app-dep");
    expect(entries[0]?.version).toBe("1.2.3");
    expect(entries[0]?.shareConfig.singleton).toBe(true);
  });
});
