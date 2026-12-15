import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type ClientEventType,
  reportClientEvent,
  resetClientEventSampling,
  shouldReportClientEvent,
} from "../../src/ui/client-events";

describe("shouldReportClientEvent", () => {
  it("reports the first events of a type, then caps at three per session", () => {
    resetClientEventSampling();
    const counts = new Map<ClientEventType, number>();
    expect(shouldReportClientEvent("hydrate", counts)).toBe(true);
    counts.set("hydrate", 1);
    expect(shouldReportClientEvent("hydrate", counts)).toBe(true);
    counts.set("hydrate", 3);
    expect(shouldReportClientEvent("hydrate", counts)).toBe(false);
  });

  it("caps each type independently", () => {
    resetClientEventSampling();
    const counts = new Map<ClientEventType, number>([["hydrate", 3]]);
    expect(shouldReportClientEvent("hydrate", counts)).toBe(false);
    expect(shouldReportClientEvent("compose", counts)).toBe(true);
  });

  it("an empty session reports everything", () => {
    resetClientEventSampling();
    expect(shouldReportClientEvent("facade")).toBe(true);
  });
});

describe("reportClientEvent", () => {
  const sent: string[] = [];
  const originalNavigator = globalThis.navigator;

  const installBeacon = (): void => {
    Object.defineProperty(globalThis, "navigator", {
      value: {
        sendBeacon: (_url: string, body?: unknown) => {
          sent.push(String(body));
          return true;
        },
      },
      configurable: true,
    });
  };

  afterEach(() => {
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
    });
    vi.restoreAllMocks();
    resetClientEventSampling();
    sent.length = 0;
  });

  const sentPayload = (): Record<string, unknown> =>
    JSON.parse(sent[0] ?? "{}") as Record<string, unknown>;

  it("captures a bounded stack alongside the signature", () => {
    installBeacon();
    const stack = Array.from(
      { length: 40 },
      (_, index) => `    at frame ${index} (app.js:1:${index})`,
    ).join("\n");
    const error = new TypeError("cannot read x");
    error.stack = `TypeError: cannot read x\n${stack}`;
    expect(reportClientEvent("hydrate", error)).toBe(true);
    const payload = sentPayload();
    expect(payload.stack).toBeDefined();
    const bounded = payload.stack as string;
    expect(bounded.split("\n").length).toBeLessThanOrEqual(12);
    expect(bounded.length).toBeLessThanOrEqual(1024);
    expect(payload.signature).toBe("TypeError: cannot read x");
  });

  it("omits the stack for non-Error values — the body keeps today's shape", () => {
    installBeacon();
    expect(reportClientEvent("hydrate", "just a string failure")).toBe(true);
    const payload = sentPayload();
    expect("stack" in payload).toBe(false);
    expect(payload.signature).toBe("NonError: just a string failure");
  });

  it("drops the stack rather than the report when the body would exceed the route cap", () => {
    installBeacon();
    const quotes = '"'.repeat(1024);
    const error = new TypeError("boom");
    error.stack = `TypeError: boom\n${quotes}`;
    expect(reportClientEvent("hydrate", error)).toBe(true);
    const payload = sentPayload();
    expect("stack" in payload).toBe(false);
    expect(payload.signature).toBe("TypeError: boom");
  });

  it("keeps the sampling cap at three per type per session", () => {
    installBeacon();
    for (let index = 0; index < 5; index += 1) reportClientEvent("compose", new Error("x"));
    expect(sent).toHaveLength(3);
  });
});
