import type { DevUnitPlan } from "../../contract";
import type { ServiceDescriptor } from "./service-descriptor";

export const devUnitPlan = (services: ReadonlyMap<string, ServiceDescriptor>): DevUnitPlan[] =>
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
  }));
