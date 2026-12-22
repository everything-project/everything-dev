import type { CompositionMap } from "./artifacts";

/** Routes one source declared under a mount nothing in this composition
 * declares. They never serve — the page is a 404 with no other signal. */
export interface DeclinedRouteGroup {
  readonly owner: string;
  readonly mount: string;
  readonly count: number;
  /** The owner is composed locally — this app authored the routes. */
  readonly local: boolean;
}

const NOT_DECLARED_RE = /^mount "(.+?)" is not declared/;

export function declinedRouteGroups(map: CompositionMap): DeclinedRouteGroup[] {
  const localOwners = new Set(
    map.sources.filter((source) => source.source === "local").map((source) => source.key),
  );
  const groups = new Map<string, DeclinedRouteGroup>();
  for (const claim of map.declined) {
    if (claim.cause !== "mount-not-declared") continue;
    const mount = NOT_DECLARED_RE.exec(claim.detail)?.[1];
    if (!mount) continue;
    const id = `${claim.owner}\u0000${mount}`;
    const group = groups.get(id);
    if (group) {
      groups.set(id, { ...group, count: group.count + 1 });
      continue;
    }
    groups.set(id, {
      owner: claim.owner,
      mount,
      count: 1,
      local: localOwners.has(claim.owner),
    });
  }
  return [...groups.values()].sort(
    (a, b) => a.owner.localeCompare(b.owner) || a.mount.localeCompare(b.mount),
  );
}
