import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CompositionArtifacts,
  CompositionMap,
} from "../../src/services/diagnostics/artifacts";
import { compositionArtifacts } from "../../src/services/diagnostics/artifacts";
import { declinedRouteGroups, routesGate } from "../../src/services/diagnostics/routes-gate";

const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "routes-gate-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const map = (
  sources: CompositionMap["sources"],
  declined: CompositionMap["declined"],
): CompositionMap => ({
  routes: [],
  sources,
  declined,
});

const notDeclared = (owner: string, id: string, mount: string) => ({
  owner,
  id,
  cause: "mount-not-declared",
  mount,
  detail: `mount "${mount}" is not declared by this runtime`,
});

const writeMap = (dir: string, value: unknown): void => {
  mkdirSync(join(dir, ".bos", "generated"), { recursive: true });
  writeFileSync(join(dir, ".bos", "generated", "composition-map.json"), JSON.stringify(value));
};

describe("declinedRouteGroups", () => {
  it("groups an app's own plugin routes by owner and mount, marked local", () => {
    const groups = declinedRouteGroups(
      map(
        [
          { key: "ui", source: "local" },
          { key: "white-elephant", source: "local" },
        ],
        [
          notDeclared("white-elephant", "_admin/admin/game", "admin"),
          notDeclared("white-elephant", "_admin/admin/players", "admin"),
          notDeclared("white-elephant", "_staff/roster", "staff"),
        ],
      ),
    );
    expect(groups).toEqual([
      { owner: "white-elephant", mount: "admin", count: 2, local: true },
      { owner: "white-elephant", mount: "staff", count: 1, local: true },
    ]);
  });

  it("an inherited remote owner's guarded routes are informational, not a failure", () => {
    const groups = declinedRouteGroups(
      map(
        [
          { key: "ui", source: "local" },
          { key: "auth", source: "remote" },
        ],
        [
          notDeclared("auth", "_authenticated/settings", "authenticated"),
          notDeclared("auth", "_authenticated/orgs/$slug", "authenticated"),
        ],
      ),
    );
    expect(groups).toEqual([{ owner: "auth", mount: "authenticated", count: 2, local: false }]);
  });

  it("only mount-not-declared counts — a declined parent already explains its children", () => {
    const groups = declinedRouteGroups(
      map(
        [{ key: "auth", source: "local" }],
        [
          {
            owner: "auth",
            id: "_authenticated/x",
            cause: "parent-declined",
            detail: 'parent "_authenticated" is declined',
          },
          {
            owner: "auth",
            id: "_public/login",
            cause: "core-wins",
            detail: 'mount "public" is declared by core ui',
          },
        ],
      ),
    );
    expect(groups).toEqual([]);
  });

  it("a claim without a structured mount still groups, from the detail line", () => {
    const groups = declinedRouteGroups(
      map(
        [{ key: "auth", source: "remote" }],
        [
          {
            owner: "auth",
            id: "_authenticated/settings",
            cause: "mount-not-declared",
            detail: 'mount "authenticated" is not declared by this runtime',
          },
        ],
      ),
    );
    expect(groups).toEqual([{ owner: "auth", mount: "authenticated", count: 1, local: false }]);
  });
});

describe("routesGate", () => {
  it("no composition map — no gate", () => {
    expect(routesGate(scratch(), { lock: null, lockPointerDigest: null, map: null })).toBeNull();
  });

  it("an app's own declined routes fail the gate, an inherited owner's do not", () => {
    const dir = scratch();
    const artifacts: CompositionArtifacts = {
      lock: null,
      lockPointerDigest: null,
      map: map(
        [
          { key: "ui", source: "local" },
          { key: "white-elephant", source: "local" },
          { key: "auth", source: "remote" },
        ],
        [
          notDeclared("white-elephant", "_admin/admin/game", "admin"),
          notDeclared("auth", "_authenticated/settings", "authenticated"),
        ],
      ),
    };
    const verdict = routesGate(dir, artifacts)!;
    expect(verdict.red).toBe(true);
    expect(verdict.detail).toEqual([
      'auth (inherited, remote): 1 route(s) wait on mount "authenticated", which this app does not declare',
      'white-elephant: 1 route(s) under mount "admin", which no source declares — they serve 404; declare the mount (a pathless layout route) or move the routes',
    ]);
  });

  it("a stale core route tree fails the gate with the remedy, and a composed one passes", () => {
    const dir = scratch();
    writeMap(dir, {
      sources: [{ key: "ui", source: "local" }],
      routes: [{ path: "/docs", owner: "docs", mount: "public" }],
      declined: [],
    });
    // A core-only tree: the stock generator ran, the composed widening did not.
    mkdirSync(join(dir, "ui", "src"), { recursive: true });
    writeFileSync(join(dir, "ui", "src", "routeTree.gen.ts"), "const core = { root: null };\n");
    const stale = routesGate(dir, compositionArtifacts(dir))!;
    expect(stale.red).toBe(true);
    expect(stale.detail).toHaveLength(1);
    expect(stale.detail[0]).toContain("run bos check --leg manifest without a live session");

    // The composed widening the core ui's build grafts into its route tree.
    mkdirSync(join(dir, "ui", "src"), { recursive: true });
    writeFileSync(
      join(dir, "ui", "src", "routeTree.gen.ts"),
      "import type { Composed } from './composed';\nconst docs: typeof Composed = null as never;\n",
    );
    const recovered = routesGate(dir, compositionArtifacts(dir))!;
    expect(recovered.red).toBe(false);
    expect(recovered.detail).toEqual([]);
  });

  it("the reader keeps sources, so a local owner is distinguishable from an inherited one", () => {
    const dir = scratch();
    writeMap(dir, {
      sources: [{ key: "demo", source: "local" }],
      routes: [],
      declined: [notDeclared("demo", "_admin/admin/game", "admin")],
    });
    expect(existsSync(join(dir, ".bos", "generated", "composition-map.json"))).toBe(true);
    expect(routesGate(dir, compositionArtifacts(dir))!.red).toBe(true);
  });
});
