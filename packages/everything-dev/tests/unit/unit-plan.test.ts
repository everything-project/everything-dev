import { describe, expect, it } from "vitest";
import type { ServiceDescriptor } from "../../src/services/dev/service-descriptor";
import { devUnitPlan, resolveMutedUnits } from "../../src/services/dev/unit-plan";

const descriptor = (key: string, owner: string, extra: Partial<ServiceDescriptor> = {}) =>
  ({
    key,
    owner,
    kind: "serve",
    source: "local",
    url: `http://localhost:${3000 + key.length}`,
    readinessPath: "/health",
    command: process.execPath,
    args: ["serve", key],
    port: 3000 + key.length,
    defaultPort: 3000 + key.length,
    ...extra,
  }) as ServiceDescriptor;

const services = new Map<string, ServiceDescriptor>([
  ["host", descriptor("host", "host")],
  ["plugin:votes", descriptor("plugin:votes", "votes")],
  ["plugin-ui:votes", descriptor("plugin-ui:votes", "votes", { port: 3011, defaultPort: 3011 })],
  [
    "builder:plugin:votes",
    descriptor("builder:plugin:votes", "votes", {
      kind: "watch",
      command: "pnpm",
      args: ["exec", "rspack", "build", "--watch"],
      port: 0,
      defaultPort: 0,
      readinessPath: "/",
    }),
  ],
  ["plugin:docs", descriptor("plugin:docs", "docs", { source: "remote", command: undefined })],
]);

describe("resolveMutedUnits (#1585)", () => {
  it("an owner name selects every unit it owns — the watcher and ui companion included", () => {
    const { muted, unknown } = resolveMutedUnits(services, ["votes"]);
    expect(muted.sort()).toEqual(["builder:plugin:votes", "plugin-ui:votes", "plugin:votes"]);
    expect(unknown).toEqual([]);
  });

  it("an exact unit key selects only that unit; a plugin id and its plugin: key are the same name", () => {
    expect(resolveMutedUnits(services, ["host"]).muted).toEqual(["host"]);
    expect(resolveMutedUnits(services, ["plugin-ui:votes"]).muted).toEqual(["plugin-ui:votes"]);
    expect(resolveMutedUnits(services, ["plugin:votes"]).muted).toEqual(["plugin:votes"]);
  });

  it("a name matching no unit is reported, so the session can fail loud", () => {
    expect(resolveMutedUnits(services, ["host", "nosuch"]).unknown).toEqual(["nosuch"]);
  });
});

describe("devUnitPlan (#1587)", () => {
  it("lists every unit with kind, owner, source, command, port and readiness", () => {
    const plan = devUnitPlan(services, new Set());
    expect(plan).toHaveLength(5);
    expect(plan[0]).toEqual({
      unit: "host",
      kind: "serve",
      owner: "host",
      source: "local",
      command: `${process.execPath} serve host`,
      port: 3004,
      readiness: "http://localhost:3004/health",
      attached: true,
    });
    const builder = plan.find((row) => row.unit === "builder:plugin:votes");
    expect(builder).toMatchObject({
      kind: "watch",
      owner: "votes",
      command: "pnpm exec rspack build --watch",
      port: 0,
      readiness: "http://localhost:3020/",
    });
    expect(plan.find((row) => row.unit === "plugin:docs")).toMatchObject({
      source: "remote",
      port: 3011,
    });
    expect(plan.find((row) => row.unit === "plugin:docs")?.command).toBeUndefined();
  });

  it("marks muted units as not attached, in plan order", () => {
    const { muted } = resolveMutedUnits(services, ["votes"]);
    const plan = devUnitPlan(services, new Set(muted));
    expect(
      plan
        .filter((row) => !row.attached)
        .map((row) => row.unit)
        .sort(),
    ).toEqual(["builder:plugin:votes", "plugin-ui:votes", "plugin:votes"].sort());
    expect(plan.map((row) => row.unit)).toEqual([...services.keys()]);
  });
});
