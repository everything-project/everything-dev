import type { ServiceDescriptor, ServiceKind } from "./service-descriptor";

/** One row of the machine-readable unit plan: what `bos dev` would run, from
 * the same descriptors the session spawns from. */
export interface DevUnitPlan {
  unit: string;
  kind: ServiceKind;
  owner: string;
  source: string;
  command?: string;
  port: number;
  readiness?: string;
  attached: boolean;
}

const matches = (descriptor: ServiceDescriptor, name: string): boolean =>
  descriptor.key === name || descriptor.owner === name || `plugin:${name}` === descriptor.key;

/** Resolve `--no-attach` names to unit keys. A name is what the operator
 * calls a unit — `host`, `ui`, `<plugin id>` — or an exact unit key; an owner
 * name selects every unit it owns. */
export const resolveMutedUnits = (
  services: ReadonlyMap<string, ServiceDescriptor>,
  names: readonly string[],
): { muted: string[]; unknown: string[] } => {
  const descriptors = [...services.values()];
  const muted = new Set<string>();
  const unknown: string[] = [];
  for (const name of names) {
    const hits = descriptors.filter((descriptor) => matches(descriptor, name));
    if (hits.length === 0) unknown.push(name);
    for (const descriptor of hits) muted.add(descriptor.key);
  }
  return { muted: [...muted], unknown };
};

export const devUnitPlan = (
  services: ReadonlyMap<string, ServiceDescriptor>,
  muted: ReadonlySet<string>,
): DevUnitPlan[] =>
  [...services.values()].map((descriptor) => ({
    unit: descriptor.key,
    kind: descriptor.kind,
    owner: descriptor.owner,
    source: descriptor.source,
    command: descriptor.command
      ? [descriptor.command, ...(descriptor.args ?? [])].join(" ")
      : undefined,
    port: descriptor.port ?? descriptor.defaultPort ?? 0,
    readiness:
      descriptor.readinessUrl ??
      (descriptor.url && descriptor.readinessPath
        ? `${descriptor.url}${descriptor.readinessPath}`
        : descriptor.readinessPath),
    attached: !muted.has(descriptor.key),
  }));
