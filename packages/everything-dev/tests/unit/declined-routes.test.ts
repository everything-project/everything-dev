import { describe, expect, it } from "vitest";
import type { CompositionMap } from "../../src/services/diagnostics/artifacts";
import { declinedRouteGroups } from "../../src/services/diagnostics/declined-routes";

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
  detail: `mount "${mount}" is not declared by this runtime`,
});

describe("declinedRouteGroups — routes under a mount no source declares (#1816)", () => {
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

  it("sorts by owner, then mount", () => {
    const groups = declinedRouteGroups(
      map(
        [
          { key: "zeta", source: "local" },
          { key: "alpha", source: "local" },
        ],
        [
          notDeclared("zeta", "a", "m2"),
          notDeclared("alpha", "b", "m9"),
          notDeclared("alpha", "c", "m1"),
        ],
      ),
    );
    expect(groups.map((group) => `${group.owner}:${group.mount}`)).toEqual([
      "alpha:m1",
      "alpha:m9",
      "zeta:m2",
    ]);
  });
});
