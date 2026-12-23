import type { PluginManifest } from "everything-dev/ui/manifest";
import { describe, expect, it } from "vitest";
import type { UiSource } from "../../src/services/ui-compose";
import {
  SharedDependencyConflictError,
  SharedProcessVersionMismatchError,
  sharedDependencyConflict,
  sharedProcessVersionMismatch,
} from "../../src/services/ui-compose";

function source(key: string, shared?: Record<string, string>): UiSource {
  return {
    key,
    mfName: key,
    manifestUrl: `https://cdn.example.com/${key}/manifest.json`,
    ...(shared ? { sharedVersions: shared } : {}),
  } as UiSource;
}

function manifestOf(name: string): PluginManifest {
  return { name } as unknown as PluginManifest;
}

describe("sharedDependencyConflict", () => {
  it("accepts a composition whose sources agree on every named singleton", () => {
    expect(
      sharedDependencyConflict([
        {
          source: source("ui", { react: "19.2.9", "react-dom": "19.2.9" }),
          manifest: manifestOf("ui"),
        },
        { source: source("votes", { react: "19.2.9" }), manifest: manifestOf("votes") },
      ]),
    ).toBeNull();
  });

  it("flags a singleton named at two versions across sources — the #546 shape", () => {
    const conflict = sharedDependencyConflict([
      { source: source("ui", { react: "19.2.9" }), manifest: manifestOf("ui") },
      { source: source("votes", { react: "19.2.4" }), manifest: manifestOf("votes") },
    ]);
    expect(conflict).toBeInstanceOf(SharedDependencyConflictError);
    expect(conflict?.name).toBe("react");
    expect(conflict?.message).toContain('"ui" was built against 19.2.9');
    expect(conflict?.message).toContain('"votes" against 19.2.4');
  });

  it("skips sources without a shared record (local dev, builds predating the field)", () => {
    expect(
      sharedDependencyConflict([
        { source: source("ui", { react: "19.2.9" }), manifest: manifestOf("ui") },
        { source: source("votes"), manifest: manifestOf("votes") },
      ]),
    ).toBeNull();
  });

  it("compares a dep named by three sources and names the divergent pair", () => {
    const conflict = sharedDependencyConflict([
      { source: source("ui", { react: "19.2.9" }), manifest: manifestOf("ui") },
      { source: source("a", { react: "19.2.9" }), manifest: manifestOf("a") },
      { source: source("b", { react: "19.2.4" }), manifest: manifestOf("b") },
    ]);
    expect(conflict?.sourceA).toBe("ui");
    expect(conflict?.sourceB).toBe("b");
  });
});

describe("sharedProcessVersionMismatch", () => {
  const installed = { react: "19.2.9", "react-dom": "19.2.9" };

  it("accepts containers built against the versions the process provides", () => {
    expect(
      sharedProcessVersionMismatch(
        [{ source: source("ui", installed), manifest: manifestOf("ui") }],
        installed,
      ),
    ).toBeNull();
  });

  it("flags a container built against a version the process does not run — the boot half of the release audit", () => {
    const mismatch = sharedProcessVersionMismatch(
      [{ source: source("ui", { react: "19.2.4" }), manifest: manifestOf("ui") }],
      installed,
    );
    expect(mismatch).toBeInstanceOf(SharedProcessVersionMismatchError);
    expect(mismatch?.name).toBe("react");
    expect(mismatch?.builtVersion).toBe("19.2.4");
    expect(mismatch?.processVersion).toBe("19.2.9");
    expect(mismatch?.message).toContain('"ui" was built against 19.2.4');
    expect(mismatch?.message).toContain("provides 19.2.9");
  });

  it("skips sources without a shared record and names the process does not provide", () => {
    expect(
      sharedProcessVersionMismatch(
        [{ source: source("ui", { sonner: "2.0.0" }), manifest: manifestOf("ui") }],
        installed,
      ),
    ).toBeNull();
  });

  it("skips unprobed process versions — they fall through to strictVersion negotiation", () => {
    expect(
      sharedProcessVersionMismatch(
        [{ source: source("ui", { react: "19.2.4" }), manifest: manifestOf("ui") }],
        { react: "unknown" },
      ),
    ).toBeNull();
  });
});
