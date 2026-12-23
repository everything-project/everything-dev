import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compositionArtifacts } from "../../src/services/diagnostics/artifacts";
import { doctorReport } from "../../src/services/diagnostics/doctor";
import { resolveOrigin } from "../../src/services/diagnostics/origin";

let dir!: string;
let registryDir!: string;
let previousRegistryDir: string | undefined;
let previousPidRegistryPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diagnostics-"));
  registryDir = mkdtempSync(join(tmpdir(), "pids-"));
  previousRegistryDir = process.env.BOS_PROCESS_REGISTRY_DIR;
  previousPidRegistryPath = process.env.BO_PID_REGISTRY_PATH;
  process.env.BOS_PROCESS_REGISTRY_DIR = registryDir;
  process.env.BO_PID_REGISTRY_PATH = join(registryDir, "pids.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(registryDir, { recursive: true, force: true });
  if (previousRegistryDir === undefined) delete process.env.BOS_PROCESS_REGISTRY_DIR;
  else process.env.BOS_PROCESS_REGISTRY_DIR = previousRegistryDir;
  if (previousPidRegistryPath === undefined) delete process.env.BO_PID_REGISTRY_PATH;
  else process.env.BO_PID_REGISTRY_PATH = previousPidRegistryPath;
});

const writeRegistry = (entries: unknown[]): void => {
  writeFileSync(join(registryDir, "pids.json"), JSON.stringify(entries));
};

const liveEntry = (configDir: string, ports: Record<string, number>) => ({
  pid: process.pid,
  configDir,
  ports,
  startedAt: Date.now(),
  ready: true,
  description: "test session",
});

describe("resolveOrigin — the precedence rule (ADR 0080)", () => {
  it("an explicit url wins over everything", async () => {
    writeRegistry([liveEntry(dir, { host: 3000 })]);
    const resolved = await resolveOrigin(dir, { url: "http://example.test:9/" });
    expect(resolved?.origin).toBe("http://example.test:9");
    expect(resolved?.source).toBe("explicit");
  });

  it("a live dev session's host origin beats the authored domain", async () => {
    writeRegistry([liveEntry(dir, { host: 4310, api: 4311 })]);
    writeFileSync(
      join(dir, "bos.app.ts"),
      `export default { name: "example.test", domain: "example.test" };\n`,
    );
    const resolved = await resolveOrigin(dir);
    expect(resolved?.origin).toBe("http://localhost:4310");
    expect(resolved?.source).toBe("session");
    expect(resolved?.session.units.map((unit) => unit.name)).toEqual(["host", "api"]);
  });

  it("with no session, the authored domain resolves as https", async () => {
    writeFileSync(
      join(dir, "bos.app.ts"),
      `export default { name: "example.test", domain: "example.test" };\n`,
    );
    const resolved = await resolveOrigin(dir);
    expect(resolved?.origin).toBe("https://example.test");
    expect(resolved?.source).toBe("authored");
  });

  it("a dead session entry is not a session", async () => {
    writeRegistry([
      liveEntry(dir, { host: 3000 }),
      { ...liveEntry(dir, { host: 4999 }), pid: 999999 },
    ]);
    const resolved = await resolveOrigin(dir);
    expect(resolved?.source).toBe("session");
    expect(resolved?.origin).toBe("http://localhost:3000");
  });
});

describe("compositionArtifacts — the one lockfile/map reader", () => {
  it("reads the lock pointer and the map routes", () => {
    mkdirSync(join(dir, ".bos", "generated"), { recursive: true });
    writeFileSync(
      join(dir, "bos.lock.json"),
      JSON.stringify({
        schemaVersion: 2,
        kind: "everything-dev/composition-lockfile",
        compositionRef: "bos://a.test/example",
        pointerDigest: "0123456789abcdef",
        release: null,
        remotes: {},
        resolvedAt: "2026-12-17T00:00:00Z",
      }),
    );
    writeFileSync(
      join(dir, ".bos", "generated", "composition-map.json"),
      JSON.stringify({
        routes: [{ path: "/settings", owner: "auth", mount: "authenticated" }],
        declined: [],
      }),
    );
    const artifacts = compositionArtifacts(dir);
    expect(artifacts.lock?.compositionRef).toBe("bos://a.test/example");
    // lockfilePointerDigest recomputes from the remotes record, not the
    // stored pointer field — with empty remotes it is the empty-record digest.
    expect(artifacts.lockPointerDigest).toMatch(/^[0-9a-f]{16}$/);
    expect(artifacts.map?.routes).toHaveLength(1);
  });

  it("absent artifacts read as null, never throw", () => {
    const artifacts = compositionArtifacts(dir);
    expect(artifacts.lock).toBeNull();
    expect(artifacts.lockPointerDigest).toBeNull();
    expect(artifacts.map).toBeNull();
  });
});

describe("doctorReport — the join (#1723)", () => {
  it("reports no session, unreachable serving, and zero drift on a bare fixture", async () => {
    writeFileSync(
      join(dir, "bos.app.ts"),
      `export default { name: "example.test", domain: "example.test" };\n`,
    );
    const report = await doctorReport({
      projectDir: dir,
      identity: { domain: "example.test", extends: "bos://a.test/example" },
    });
    expect(report.session.live).toBe(false);
    expect(report.identity.domain).toBe("example.test");
    expect(report.origin?.source).toBe("authored");
    expect(report.serving?.reachable).toBe(false);
    expect(report.drift).toEqual([]);
    expect(report.recentErrors).toEqual([]);
  });

  it("joins the composition verdict into the report", async () => {
    const report = await doctorReport({
      projectDir: dir,
      identity: { domain: "example.test", extends: "bos://a.test/example" },
      verdict: {
        coherent: false,
        checks: [
          {
            requirement: "declared-version-coherence",
            plane: "boot",
            verdict: "violated",
            subject: { kind: "remote", id: "votes" },
            expected: "react 19.2.9",
            actual: "react 19.2.4",
            remediation: "pnpm --filter votes-ui add react@19.2.9",
            detail:
              'plugin ui "votes" resolves react 19.2.4 but the serving core ui embeds react 19.2.9',
          },
        ],
      },
    });
    expect(report.composition.coherent).toBe(false);
    expect(report.composition.checks[0]?.actual).toBe("react 19.2.4");
    expect(report.drift).toEqual([]);
  });

  it("a report without a built runtime carries the coherent empty verdict", async () => {
    const report = await doctorReport({
      projectDir: dir,
      identity: { domain: "example.test", extends: "bos://a.test/example" },
    });
    expect(report.composition).toEqual({ coherent: true, checks: [] });
  });

  it("detects composed routes missing from the generated route tree (#1765 drift class)", async () => {
    mkdirSync(join(dir, ".bos", "generated"), { recursive: true });
    mkdirSync(join(dir, "ui", "src"), { recursive: true });
    writeFileSync(
      join(dir, ".bos", "generated", "composition-map.json"),
      JSON.stringify({
        routes: [
          { path: "/", owner: "ui", mount: "public" },
          { path: "/settings", owner: "auth", mount: "authenticated" },
          { path: "/chat", owner: "ai", mount: "authenticated" },
        ],
        declined: [],
      }),
    );
    writeFileSync(
      join(dir, "ui", "src", "routeTree.gen.ts"),
      `const Map = { "/settings": typeof ComposedSettingsRoute };\n`,
    );
    const report = await doctorReport({ projectDir: dir });
    expect(report.drift).toHaveLength(1);
    expect(report.drift[0]?.detail).toContain("core-only regeneration");
  });

  it("no drift when the route tree carries every composed route", async () => {
    mkdirSync(join(dir, ".bos", "generated"), { recursive: true });
    mkdirSync(join(dir, "ui", "src"), { recursive: true });
    writeFileSync(
      join(dir, ".bos", "generated", "composition-map.json"),
      JSON.stringify({ routes: [{ path: "/", owner: "core", mount: "public" }], declined: [] }),
    );
    writeFileSync(join(dir, "ui", "src", "routeTree.gen.ts"), `path: "/"\n`);
    const report = await doctorReport({ projectDir: dir });
    expect(report.drift).toEqual([]);
  });
});
