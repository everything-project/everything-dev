import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";
import { resolveSelection } from "../../src/services/dev/selection";
import type { ServiceDescriptor } from "../../src/services/dev/service-descriptor";

const descriptor = (overrides: Partial<ServiceDescriptor> & { key: string }): ServiceDescriptor =>
  ({
    kind: "serve",
    owner: overrides.key,
    port: 3000,
    ...overrides,
  }) as ServiceDescriptor;

const services = new Map<string, ServiceDescriptor>([
  ["host", descriptor({ key: "host", owner: "host", kind: "serve" })],
  ["api", descriptor({ key: "api", owner: "api" })],
  ["ui", descriptor({ key: "ui", owner: "ui", kind: "watch" })],
  ["auth", descriptor({ key: "auth", owner: "auth" })],
  ["plugin:registry", descriptor({ key: "plugin:registry", owner: "registry" })],
  ["plugin-ui:registry", descriptor({ key: "plugin-ui:registry", owner: "registry" })],
  ["builder:registry", descriptor({ key: "builder:registry", owner: "registry", kind: "watch" })],
]);

const run = (input: Parameters<typeof resolveSelection>[1]) =>
  Effect.runPromiseExit(resolveSelection(services, input)).then((exit) => {
    if (Exit.isFailure(exit)) throw new Error(`failed: ${String(exit.cause)}`);
    return exit.value;
  });

describe("the unit-selection axes (#1585)", () => {
  it("no axes selects everything", async () => {
    const { selected, notices } = await run({});
    expect(selected.size).toBe(services.size);
    expect(notices).toEqual([]);
  });

  it("--only runs the named units plus the host, and the named units' siblings ride along", async () => {
    const { selected } = await run({ only: ["plugin:registry"] });
    expect([...selected.keys()].sort()).toEqual([
      "builder:registry",
      "host",
      "plugin-ui:registry",
      "plugin:registry",
    ]);
  });

  it("--skip removes the named units and their siblings", async () => {
    const { selected } = await run({ skip: ["registry"] });
    expect(selected.has("plugin:registry")).toBe(false);
    expect(selected.has("plugin-ui:registry")).toBe(false);
    expect(selected.has("builder:registry")).toBe(false);
    expect(selected.has("host")).toBe(true);
  });

  it("--skip applies after --only", async () => {
    const { selected } = await run({ only: ["plugin:registry", "ui"], skip: ["ui"] });
    expect(selected.has("ui")).toBe(false);
    expect(selected.has("plugin:registry")).toBe(true);
  });

  it("the host survives --skip with a notice — the session always has a server", async () => {
    const { selected, notices } = await run({ skip: ["host"] });
    expect(selected.has("host")).toBe(true);
    expect(notices.join(" ")).toContain("host cannot be skipped");
  });

  it("unknown unit names fail loud, naming what exists", async () => {
    const exit = await Effect.runPromiseExit(resolveSelection(services, { only: ["nope"] }));
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const failure = String(exit.cause);
      expect(failure).toContain("nope");
      expect(failure).toContain("plugin:registry");
    }
  });

  it("comma lists split into names", async () => {
    const { selected } = await run({ only: ["api,ui"] });
    expect(selected.has("api")).toBe(true);
    expect(selected.has("ui")).toBe(true);
    expect(selected.has("auth")).toBe(false);
  });
});
