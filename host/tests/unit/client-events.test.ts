import { convergenceVerdict } from "everything-dev/convergence";
import { afterEach, describe, expect, it } from "vitest";
import {
  clampClientEvent,
  clientEventTally,
  isClientEventType,
  recordClientEvent,
  resetClientEvents,
} from "../../src/services/client-events";

afterEach(() => resetClientEvents());

describe("isClientEventType", () => {
  it("accepts the three sensor classes", () => {
    expect(isClientEventType("hydrate")).toBe(true);
    expect(isClientEventType("compose")).toBe(true);
    expect(isClientEventType("facade")).toBe(true);
  });

  it("rejects anything else", () => {
    expect(isClientEventType("telemetry")).toBe(false);
    expect(isClientEventType("")).toBe(false);
  });
});

describe("clampClientEvent", () => {
  it("caps route and signature length", () => {
    const clamped = clampClientEvent({
      type: "hydrate",
      route: `/${"a".repeat(500)}`,
      signature: `${"s".repeat(500)}`,
    });
    expect(clamped.route.length).toBe(200);
    expect(clamped.signature.length).toBe(120);
  });
});

describe("recordClientEvent + clientEventTally", () => {
  it("counts per class and totals", () => {
    recordClientEvent({ type: "hydrate", route: "/", signature: "TypeError: x" });
    recordClientEvent({ type: "hydrate", route: "/", signature: "TypeError: x" });
    recordClientEvent({ type: "compose", route: "/p", signature: "SkewError: y" });
    const tally = clientEventTally();
    expect(tally.total).toBe(3);
    expect(tally.hydrateErrors).toBe(2);
    expect(tally.composePayloadMalformed).toBe(1);
    expect(tally.entries[0]).toMatchObject({ count: 2, signature: "TypeError: x" });
  });

  it("bounds the key space — overflow lands in one bucket", () => {
    for (let i = 0; i < 300; i += 1) {
      recordClientEvent({ type: "hydrate", route: `/r${i}`, signature: `sig-${i}` });
    }
    const tally = clientEventTally();
    expect(tally.entries.length).toBe(256);
    expect(tally.overflow).toBe(44);
    expect(tally.total + tally.overflow).toBe(300);
  });

  it("feeds the convergence verdict's degraded arm", () => {
    recordClientEvent({ type: "hydrate", route: "/", signature: "TypeError: x" });
    const tally = clientEventTally();
    const verdict = convergenceVerdict({
      servedPointerDigest: "digest",
      clientEvents: {
        hydrateErrors: tally.hydrateErrors,
        composePayloadMalformed: tally.composePayloadMalformed,
        facadeFailures: tally.facadeFailures,
      },
    });
    expect(verdict).toEqual({
      status: "client-events-degraded",
      counts: { hydrateErrors: 1 },
    });
  });

  it("a healthy boot with silent clients stays healthy", () => {
    const tally = clientEventTally();
    const verdict = convergenceVerdict({
      servedPointerDigest: "digest",
      clientEvents: {
        hydrateErrors: tally.hydrateErrors,
        composePayloadMalformed: tally.composePayloadMalformed,
        facadeFailures: tally.facadeFailures,
      },
    });
    expect(verdict).toEqual({ status: "healthy" });
  });
});
