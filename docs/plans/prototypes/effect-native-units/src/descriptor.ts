/**
 * The mini-descriptor — placement lives HERE, not in unit code. Flipping the
 * vault between carriers is this file's one field; unit code never changes.
 */
export type Carrier = "in-process" | "program";

export interface UnitSpec {
  readonly carrier: Carrier;
  /** program carrier only: the loopback port the supervisor assigns */
  readonly port?: number;
  /** boot order: units boot after their dependencies are healthy */
  readonly dependsOn?: readonly string[];
}

export interface Descriptor {
  readonly units: Record<string, UnitSpec>;
}

export const DASHBOARD_PORT = 4610;
export const VAULT_PROGRAM_PORT = 4611;
export const ORCHESTRATOR_PROGRAM_PORT = 4621;

/** `mixed` (default): vault as a program, orchestrator in-process. */
export const buildDescriptor = (mode: "mixed" | "in-process"): Descriptor => ({
  units: {
    vault: {
      carrier: mode === "mixed" ? "program" : "in-process",
      port: VAULT_PROGRAM_PORT,
    },
    orchestrator: {
      carrier: "in-process",
      dependsOn: ["vault"],
    },
  },
});
