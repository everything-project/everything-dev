import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCiLogPrinter, formatEvent } from "../../src/services/dev/log-format";
import {
  classifyEvent,
  createDevLogger,
  type LogEvent,
  parseLogFileText,
  readDevLatestEvents,
} from "../../src/services/dev/logs";

let tempDir: string;

const event = (overrides: Partial<LogEvent> = {}): LogEvent => ({
  timestamp: Date.UTC(2026, 11, 16, 9, 0, 0),
  source: "api",
  line: "listening on :3001",
  isError: false,
  level: "info",
  category: "lifecycle",
  kind: "unit",
  ...overrides,
});

describe("formatEvent", () => {
  it("renders the one text layout for terminal and file surfaces", () => {
    const line = formatEvent(event(), "file");
    expect(line).toBe("[2026-12-16T09:00:00.000Z] [api] [OUT] listening on :3001");
    expect(formatEvent(event(), "terminal")).toBe(line);
  });

  it("the file copy of a browser event renders the source tag once, without color", () => {
    const browserError = event({
      source: "browser",
      line: "/counter: TypeError: nope",
      isError: true,
      level: "error",
      kind: "browser",
      url: "http://localhost:3000/counter",
    });
    const copy = formatEvent(browserError, "file");
    expect(copy).toBe("[2026-12-16T09:00:00.000Z] [browser] [ERR] /counter: TypeError: nope");
    expect(copy).not.toContain("\x1b");
    expect(formatEvent(browserError, "terminal")).not.toContain("\x1b");
  });

  it("outside CI, the ci surface degrades to the file layout", () => {
    const previous = process.env.GITHUB_ACTIONS;
    delete process.env.GITHUB_ACTIONS;
    try {
      expect(formatEvent(event(), "ci")).toBe(formatEvent(event(), "file"));
    } finally {
      if (previous === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = previous;
    }
  });

  it("under CI, build diagnostics carry ::error markers", () => {
    process.env.GITHUB_ACTIONS = "true";
    try {
      const fileLine = formatEvent(
        event({
          line: "File: src/routes/index.tsx",
          level: "error",
          isError: true,
          category: "build",
        }),
        "ci",
      );
      expect(fileLine).toContain("::error file=src/routes/index.tsx::");

      const diagnostic = formatEvent(
        event({
          line: "  × Package subpath './dist/client/hmr.js' is not defined",
          level: "error",
          isError: true,
          category: "build",
        }),
        "ci",
      );
      expect(diagnostic).toContain("::error ::");

      const plainError = formatEvent(
        event({ line: "unrelated failure", level: "error", isError: true }),
        "ci",
      );
      expect(plainError).not.toContain("::error");
    } finally {
      delete process.env.GITHUB_ACTIONS;
    }
  });
});

describe("createCiLogPrinter", () => {
  it("opens a group at a one-shot builder's first output and closes it on source change", () => {
    const printer = createCiLogPrinter();
    expect(printer.print({ source: "builder-ui:docs", line: "building" })).toBe(
      "::group::builder-ui:docs\nbuilding",
    );
    expect(printer.print({ source: "builder-ui:docs", line: "compiled" })).toBe("compiled");
    expect(printer.print({ source: "api", line: "ready" })).toBe("::endgroup::\nready");
    expect(printer.end()).toBe(null);
  });

  it("closes an open group at end", () => {
    const printer = createCiLogPrinter();
    printer.print({ source: "builder-ui:docs", line: "building" });
    expect(printer.end()).toBe("::endgroup::");
    expect(printer.end()).toBe(null);
  });
});

describe("NDJSON log wire", () => {
  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("persists one JSON object per line and reads it back as events", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "ndjson-logs-"));
    const logger = await createDevLogger(tempDir, "wire");
    await logger.write({
      timestamp: Date.UTC(2026, 11, 16, 9, 0, 0),
      source: "plugin:votes",
      line: "warn: stale manifest",
      isError: false,
      level: "warn",
      category: "mf",
      kind: "unit",
    });

    const raw = readFileSync(logger.latestFile, "utf8");
    const dataLine = raw.split("\n").find((line) => line.startsWith("{"));
    expect(JSON.parse(dataLine!)).toMatchObject({
      source: "plugin:votes",
      level: "warn",
      kind: "unit",
    });

    const events = await readDevLatestEvents(tempDir);
    expect(formatEvent(events[0]!, "file")).toContain("[plugin:votes] [OUT] warn: stale manifest");
  });

  it("normalizes lenient entries at the persistence edge", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "ndjson-logs-"));
    const logger = await createDevLogger(tempDir, "lenient");
    await logger.write({ timestamp: 1, source: "ui", line: "boom", isError: true });

    const events = parseLogFileText(readFileSync(logger.logFile, "utf8"));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: "error", kind: "unit", category: "other" });
  });

  it("reads pre-NDJSON text log files through the same reader", () => {
    const legacy = [
      "# everything-dev dev session: old",
      "# Started: 2026-12-01T00:00:00.000Z",
      "[2026-12-01T09:00:00.000Z] [api] [OUT] ready in 412 ms",
      "[2026-12-01T09:00:01.000Z] [api] [ERR] connect ECONNREFUSED",
    ].join("\n");
    const events = parseLogFileText(legacy);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ source: "api", level: "info", isError: false });
    expect(events[1]).toMatchObject({ source: "api", level: "error", isError: true });
    expect(formatEvent(events[1]!, "file")).toContain("[api] [ERR] connect ECONNREFUSED");
  });

  it("skips torn final lines without losing the rest", () => {
    const events = parseLogFileText(
      [
        '{"timestamp":1,"source":"api","line":"ok","isError":false}',
        '{"timestamp":2,"source":"api"',
      ].join("\n"),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.line).toBe("ok");
  });

  it("carries kind, stack and url on classified events", () => {
    const bos = classifyEvent({ source: "bos", line: "adopt failed" });
    expect(bos.kind).toBe("bos");
    const browser = classifyEvent({ source: "browser", line: "hydrate threw" });
    expect(browser.kind).toBe("browser");
    const withMeta = classifyEvent({
      source: "ui",
      line: "error",
      isError: true,
      kind: "browser",
      stack: "at hydrate",
      url: "https://everything.dev/docs",
    });
    expect(withMeta.stack).toBe("at hydrate");
    expect(withMeta.url).toBe("https://everything.dev/docs");
  });
});
