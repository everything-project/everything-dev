import { Schema } from "effect";
import type { ServiceDescriptor } from "./service-descriptor";

export const DevUnitPlanSchema = Schema.Struct({
  unit: Schema.String,
  kind: Schema.String,
  owner: Schema.String,
  source: Schema.String,
  command: Schema.optional(Schema.String),
  port: Schema.Finite,
  readiness: Schema.optional(Schema.String),
});

export type DevUnitPlan = Schema.Schema.Type<typeof DevUnitPlanSchema>;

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
