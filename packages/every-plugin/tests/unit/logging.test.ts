import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logging, type LoggingEvent } from "../../src/logging";

const event = (overrides: Partial<LoggingEvent> = {}): LoggingEvent => ({
  source: "bos",
  line: "something happened",
  level: "warn",
  timestamp: 1_700_000_000_000,
  ...overrides,
});

describe("Logging.emit — the non-Effect funnel", () => {
  beforeEach(() => {
    Logging.detachSink();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Logging.detachSink();
    vi.restoreAllMocks();
  });

  it("a attached sink receives the event and the console stays silent", () => {
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    const received: LoggingEvent[] = [];
    Logging.attachSink((event) => received.push(event), { file: () => {}, export: () => {} });

    Logging.emit(event({ line: "config warn" }));

    expect(received).toEqual([event({ line: "config warn" })]);
    expect(print).not.toHaveBeenCalled();
    Logging.detachSink();
  });

  it("without a sink the event falls back to the console, warn prefixed", () => {
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    Logging.emit(event({ line: "config warn" }));
    expect(print).toHaveBeenCalledWith("[WARN] config warn");
  });

  it("info-level fallback prints bare, error prefixed", () => {
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    Logging.emit(event({ level: "info", line: "plain" }));
    Logging.emit(event({ level: "error", line: "bad" }));
    expect(print).toHaveBeenNthCalledWith(1, "plain");
    expect(print).toHaveBeenNthCalledWith(2, "[ERROR] bad");
  });

  it("the capture lifecycle: buffer until attach or flush", () => {
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    const file: LoggingEvent[] = [];
    Logging.capture();
    Logging.emit(event({ level: "info", line: "early info" }));
    Logging.emit(event({ level: "error", line: "early error" }));
    expect(print).not.toHaveBeenCalled();

    Logging.attachSink(() => {}, { file: (entry) => file.push(entry), export: () => {} });
    expect(file.map((entry) => entry.line)).toEqual(["early info", "early error"]);
    expect(print).not.toHaveBeenCalled();

    Logging.flush();
    expect(print).toHaveBeenCalledWith("[ERROR] early error");
    expect(print).not.toHaveBeenCalledWith(expect.stringContaining("early info"));
  });
});
