import { describe, expect, it } from "vitest";
import {
  type ClientEventType,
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
