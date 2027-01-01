import { describe, expect, it, vi } from "vitest";
import {
  classifyEvent,
  createLogPipeline,
  deriveBuildState,
  type LogEvent,
  type LogLevel,
  type RawLogLine,
  resolveLogLevel,
  stripAnsi,
  stripSpinnerFrames,
} from "../../src/services/dev/logs";

const normalizeLines = (lines: string[], source = "test"): string[] => {
  const file: string[] = [];
  const pipeline = createLogPipeline({
    thresholds: { file: "debug", display: "warn", export: "warn" },
    sinks: {
      display: () => {},
      file: (event) => file.push(event.line),
      export: () => {},
    },
  });
  for (const line of lines) pipeline.ingest({ source, line });
  pipeline.flush();
  return file;
};

// Fixtures modeled on real `bos dev` session output: Effect Logger
// pretty-printed objects, Better Auth stdout warnings, dev-server banner
// blocks, rspack/rsbuild chatter, node ExperimentalWarning stack traces,
// and SIGTERM exit lines.
const EFFECT_LOGGER_OBJECT = [
  "[INFO] (api) Request context",
  "{",
  '  "method": "GET",',
  '  "path": "/api/health",',
  '  "status": 200',
  "}",
];

const EXPERIMENTAL_WARNING = [
  "(node:4242) ExperimentalWarning: The Fetch API is an experimental feature.",
  "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
  "    at Object.<anonymous> (/app/host/src/index.ts:3:1)",
];

const BETTER_AUTH_WARN_STDOUT = [
  "WARN [Better Auth]: No API key provided, skipping request",
  "WARN [Better Auth]: Session cookie missing, falling back to anonymous",
];

const DB_STARTUP = [
  "[Database] Initializing connection pool",
  "[Database] Applying migrations",
  "[Database] Migrations applied in 128ms",
];

const BANNER_BLOCK = [
  "🚀 📡 📖 💚",
  "➜ Local:   http://localhost:3003/",
  "➜ Network: http://192.168.1.4:3003/",
];

const RSPACK_CHATTER = [
  "rspack.config.js not found — using the every-plugin build composition",
  "Rspack compiled successfully in 2314 ms",
  "[ Federation Runtime ] Version 0.8.11 from ui of shared singleton module react",
];

const SHUTDOWN_LINES = [
  "Process exited after ready (exit code: 0)",
  "Process exited after ready (exit code: 1)",
  "[SIGTERM] Shutting down service",
];

const toRaw = (lines: string[], source = "api", isError = false): RawLogLine[] =>
  lines.map((line) => ({ source, line, isError }));

describe("stripAnsi", () => {
  it("strips SGR sequences and OSC titles", () => {
    expect(stripAnsi("\x1b[32mready\x1b[0m")).toBe("ready");
    expect(stripAnsi("\x1b]0;window title\x07done")).toBe("done");
    expect(stripAnsi("➜ Local:   http://localhost:3003/")).toBe(
      "➜ Local:   http://localhost:3003/",
    );
  });
});

describe("stripSpinnerFrames — the wire never carries animation (#1716)", () => {
  it("strips a leading spinner frame from content lines", () => {
    expect(stripSpinnerFrames("◒ building ui...")).toBe("building ui...");
    expect(stripSpinnerFrames("◐  Installing dependencies... (3s)")).toBe(
      "Installing dependencies... (3s)",
    );
  });

  it("reduces animation ticks to nothing", () => {
    expect(stripSpinnerFrames("◒").trim()).toBe("");
    expect(stripSpinnerFrames(stripAnsi("⠹ \x1b[2mresolving\x1b[0m"))).toBe("resolving");
  });

  it("leaves ordinary lines untouched", () => {
    expect(stripSpinnerFrames("ready in 412ms")).toBe("ready in 412ms");
    expect(stripSpinnerFrames("the answer is ◒ of them")).toBe("the answer is ◒ of them");
  });
});

describe("normalizeLines", () => {
  it("collapses Effect Logger multi-line objects into one event per logical log", () => {
    const events = normalizeLines(EFFECT_LOGGER_OBJECT);
    expect(events).toHaveLength(1);
    expect(events[0]).toContain("Request context");
    expect(events[0]).toContain('"path": "/api/health"');
    expect(events[0]).toContain("}");
  });

  it("collapses multi-line stack traces into a single event", () => {
    const events = normalizeLines(EXPERIMENTAL_WARNING);
    expect(events).toHaveLength(1);
    expect(events[0]).toContain("ExperimentalWarning");
    expect(events[0]).toContain("at process.processTicksAndRejections");
  });

  it("keeps ordinary lines as separate events", () => {
    const events = normalizeLines(["ready in 412 ms", "Listening on http://localhost:3001"]);
    expect(events).toEqual(["ready in 412 ms", "Listening on http://localhost:3001"]);
  });

  it("keeps each process's lines in its own events", () => {
    const events = normalizeLines(["[Database] Initializing connection pool"]);
    expect(events).toHaveLength(1);
  });
});

describe("classifyEvent", () => {
  it("classifies Better Auth WARN lines on stdout as warn", () => {
    for (const line of BETTER_AUTH_WARN_STDOUT) {
      const event = classifyEvent({ source: "api", line, isError: false });
      expect(event.level).toBe("warn");
    }
  });

  it("classifies stderr error-ish lines as error", () => {
    const event = classifyEvent({
      source: "host",
      line: "Error: connect ECONNREFUSED 127.0.0.1:5432",
      isError: true,
    });
    expect(event.level).toBe("error");
  });

  it("classifies dev-server banner blocks as banner", () => {
    for (const line of BANNER_BLOCK) {
      const event = classifyEvent({ source: "ui", line, isError: false });
      expect(event.category).toBe("banner");
      expect(event.level).not.toBe("error");
    }
    expect(classifyEvent({ source: "ui", line: "🚀 📡 📖 💚", isError: false }).category).toBe(
      "banner",
    );
  });

  it("classifies rspack/rsbuild and federation chatter as build/mf", () => {
    expect(
      classifyEvent({ source: "plugin:apps", line: RSPACK_CHATTER[0], isError: false }).category,
    ).toBe("build");
    expect(
      classifyEvent({ source: "plugin:apps", line: RSPACK_CHATTER[1], isError: false }).category,
    ).toBe("build");
    const mf = classifyEvent({ source: "host", line: RSPACK_CHATTER[2], isError: false });
    expect(mf.category).toBe("mf");
    expect(mf.level).not.toBe("error");
  });

  it("classifies [Database] startup lines as db info", () => {
    for (const line of DB_STARTUP) {
      const event = classifyEvent({ source: "api", line, isError: false });
      expect(event.category).toBe("db");
      expect(event.level).toBe("info");
    }
  });

  it("classifies clean exit (code 0) as shutdown info, not error", () => {
    const event = classifyEvent({ source: "api", line: SHUTDOWN_LINES[0], isError: true });
    expect(event.category).toBe("shutdown");
    expect(event.level).toBe("info");
    expect(event.isError).toBe(false);
  });

  it("keeps non-zero exits as errors", () => {
    const event = classifyEvent({ source: "api", line: SHUTDOWN_LINES[1], isError: true });
    expect(event.category).toBe("shutdown");
    expect(event.level).toBe("error");
    expect(event.isError).toBe(true);
  });

  it("classifies SIGTERM-signalled exits as shutdown info, not error", () => {
    const event = classifyEvent({
      source: "api",
      line: "Process exited after ready (signal: SIGTERM)",
      isError: true,
    });
    expect(event.category).toBe("shutdown");
    expect(event.level).toBe("info");
    expect(event.isError).toBe(false);
  });

  it("keeps crash signals as errors", () => {
    const event = classifyEvent({
      source: "api",
      line: "Process exited after ready (signal: SIGSEGV)",
      isError: true,
    });
    expect(event.category).toBe("shutdown");
    expect(event.level).toBe("error");
    expect(event.isError).toBe(true);
  });

  it("classifies shutdown signals as shutdown lifecycle", () => {
    const event = classifyEvent({ source: "host", line: SHUTDOWN_LINES[2], isError: false });
    expect(event.category).toBe("shutdown");
  });

  it("marks legacy noise patterns as mf info so level filtering can drop them", () => {
    const event = classifyEvent({
      source: "host",
      line: "Executing an Effect versioned 4.0.0-rc.112 with a Runtime of version 4.0.0-rc.100",
      isError: false,
    });
    expect(event.category).toBe("mf");
    expect(event.level).toBe("info");
  });

  it("classifies readiness lifecycle messages as info", () => {
    const event = classifyEvent({ source: "ui", line: "ready in 412 ms", isError: false });
    expect(event.category).toBe("lifecycle");
    expect(event.level).toBe("info");
  });

  it("keeps stderr-flagged unknown lines as errors", () => {
    const event = classifyEvent({ source: "host", line: "something unexpected", isError: true });
    expect(event.level).toBe("error");
  });

  it("promotes rsbuild stdout diagnostics (File:/×) to error so they pass the warn filter", () => {
    const file = classifyEvent({
      source: "ui",
      line: "File: data-uri virtual module (import%20%7B%20init%20%7D%20fr...)",
      isError: false,
    });
    expect(file.level).toBe("error");
    expect(file.category).toBe("build");

    const detail = classifyEvent({
      source: "ui",
      line: "  × Package subpath './dist/client/hmr.js' is not defined by \"exports\" in …/package.json",
      isError: false,
    });
    expect(detail.level).toBe("error");
    expect(detail.category).toBe("build");
  });

  it("surfaces build diagnostics on the display tail at the default warn level", () => {
    const display: string[] = [];
    const file: string[] = [];
    const pipeline = createLogPipeline({
      thresholds: { file: "debug", display: "warn", export: "warn" },
      sinks: {
        display: (event) => display.push(event.line),
        file: (event) => file.push(event.line),
        export: () => {},
      },
    });
    for (const raw of toRaw(
      [
        "File: data-uri virtual module (import%20%7B%20init%20%7D%20fr...)",
        "  × Package subpath './dist/client/hmr.js' is not defined by \"exports\"",
      ],
      "ui",
    ))
      pipeline.ingest(raw);
    pipeline.ingest({ source: "ui", line: "error   Build error: ", isError: true });
    pipeline.flush();

    expect(file).toHaveLength(3);
    expect(display).toHaveLength(3);
    expect(display.join("\n")).toContain("Package subpath");
  });
});

describe("deriveBuildState (#1584)", () => {
  it("fails on the diagnostics the pipeline promotes to error", () => {
    expect(
      deriveBuildState("File: data-uri virtual module (import%20%7B%20init%20%7D%20fr...)"),
    ).toBe("failed");
    expect(
      deriveBuildState(
        "  × Package subpath './dist/client/hmr.js' is not defined by \"exports\" in …/package.json",
      ),
    ).toBe("failed");
  });

  it("succeeds on the compiled lifecycle lines, ANSI stripped", () => {
    expect(deriveBuildState("Rspack compiled successfully in 2314 ms")).toBe("ok");
    expect(deriveBuildState("built in 0.24 s")).toBe("ok");
    expect(deriveBuildState("\x1b[32mRspack compiled successfully in 2314 ms\x1b[0m")).toBe("ok");
  });

  it("reads compile-start build chatter as building", () => {
    expect(deriveBuildState("Building for production...")).toBe("building");
    expect(deriveBuildState("rsbuild v1.5.3 is starting the dev server...")).toBe("building");
  });

  it("leaves non-build lines alone so a failed state survives unrelated chatter", () => {
    expect(deriveBuildState("[Database] Initializing connection pool")).toBe(null);
    expect(deriveBuildState("Listening on http://localhost:3001")).toBe(null);
    expect(deriveBuildState("ready in 412 ms")).toBe(null);
  });
});

describe("resolveLogLevel", () => {
  it("defaults to warn", () => {
    expect(resolveLogLevel({})).toBe("warn");
  });

  it("honors BOS_LOG_LEVEL", () => {
    expect(resolveLogLevel({ BOS_LOG_LEVEL: "info" })).toBe("info");
    expect(resolveLogLevel({ BOS_LOG_LEVEL: "debug" })).toBe("debug");
  });

  it("flag beats env", () => {
    expect(resolveLogLevel({ BOS_LOG_LEVEL: "info" }, "error")).toBe("error");
  });

  it("DEBUG means show everything", () => {
    expect(resolveLogLevel({ DEBUG: "true" })).toBe("debug");
    expect(resolveLogLevel({ DEBUG: "1" })).toBe("debug");
  });

  it("ignores invalid values", () => {
    expect(resolveLogLevel({ BOS_LOG_LEVEL: "loud" })).toBe("warn");
  });
});

describe("createLogPipeline broadcast", () => {
  const makePipeline = (level?: LogLevel, collapseWindowMs?: number) => {
    const display: Array<{ source: string; line: string; isError: boolean }> = [];
    const file: string[] = [];
    const exported: string[] = [];
    const pipeline = createLogPipeline({
      thresholds: { file: "debug", display: level ?? "warn", export: level ?? "warn" },
      collapseWindowMs,
      sinks: {
        display: (event) =>
          display.push({
            source: event.source,
            line: event.line,
            isError: event.level === "error",
          }),
        file: (event) => file.push(event.line),
        export: (event) => exported.push(event.line),
      },
    });
    return { pipeline, display, file, exported };
  };

  it("file sink receives every line, display and export are filtered at warn", () => {
    const { pipeline, display, file, exported } = makePipeline();
    for (const raw of [
      ...toRaw(BANNER_BLOCK, "ui"),
      ...toRaw(RSPACK_CHATTER, "plugin:apps"),
      ...toRaw(DB_STARTUP, "api"),
      ...toRaw(BETTER_AUTH_WARN_STDOUT.slice(0, 1), "api"),
      ...toRaw(EFFECT_LOGGER_OBJECT, "api"),
    ]) {
      pipeline.ingest(raw);
    }
    pipeline.flush();

    expect(file).toHaveLength(
      BANNER_BLOCK.length + RSPACK_CHATTER.length + DB_STARTUP.length + 1 + 1,
    );
    expect(exported).toEqual(["WARN [Better Auth]: No API key provided, skipping request"]);
    expect(display.map((d) => d.line)).toEqual(exported);
  });

  it("identical consecutive lines from one source fold into one run, tallied (xN)", () => {
    const { pipeline, display, file } = makePipeline("info");
    for (const raw of toRaw(
      ["watch rebuild done", "watch rebuild done", "watch rebuild done"],
      "host",
    ))
      pipeline.ingest(raw);
    for (const raw of toRaw(["listening on 3000"], "host")) pipeline.ingest(raw);
    pipeline.flush();

    expect(display.map((d) => d.line)).toEqual([
      "watch rebuild done",
      "watch rebuild done (x3)",
      "listening on 3000",
    ]);
    expect(file).toHaveLength(4);
  });

  it("a run is per source — the same line from two units never folds", () => {
    const { pipeline, display } = makePipeline("info");
    for (const raw of [...toRaw(["ready"], "api"), ...toRaw(["ready"], "auth")])
      pipeline.ingest(raw);
    pipeline.flush();

    expect(display.map((d) => d.source)).toEqual(["api", "auth"]);
    expect(display.map((d) => d.line)).toEqual(["ready", "ready"]);
  });

  it("the window ends a run: a later repeat starts a fresh one", async () => {
    const { pipeline, display } = makePipeline("info", 20);
    for (const raw of toRaw(["tick", "tick"], "host")) pipeline.ingest(raw);
    pipeline.flush();
    await vi.waitFor(() => expect(display.map((d) => d.line)).toEqual(["tick", "tick (x2)"]));
    for (const raw of toRaw(["tick", "tick"], "host")) pipeline.ingest(raw);
    pipeline.flush();

    expect(display.map((d) => d.line)).toEqual(["tick", "tick (x2)", "tick", "tick (x2)"]);
  });

  it("errors never fold, and settle the run before them", () => {
    const { pipeline, display } = makePipeline("info");
    for (const raw of [
      ...toRaw(["reconnecting", "reconnecting"], "api"),
      ...toRaw(["ECONNREFUSED"], "api", true),
      ...toRaw(["ECONNREFUSED"], "api", true),
    ])
      pipeline.ingest(raw);
    pipeline.flush();

    expect(display.map((d) => d.line)).toEqual([
      "reconnecting",
      "reconnecting (x2)",
      "ECONNREFUSED",
      "ECONNREFUSED",
    ]);
    expect(display.map((d) => d.isError)).toEqual([false, false, true, true]);
  });

  it("a stated severity survives: a captured warn line is warn, not info, and shows at the default level", () => {
    const { pipeline, display, exported } = makePipeline();
    pipeline.ingest({
      source: "host",
      line: "renderer deprecation ahead",
      isError: false,
      level: "warn",
    });
    pipeline.ingest({ source: "host", line: "plain log" });
    pipeline.flush();

    expect(display.map((d) => d.line)).toEqual(["renderer deprecation ahead"]);
    expect(exported).toEqual(["renderer deprecation ahead"]);
  });

  it("each sink follows its own threshold", () => {
    const display: string[] = [];
    const file: string[] = [];
    const exported: string[] = [];
    const pipeline = createLogPipeline({
      thresholds: { file: "debug", display: "error", export: "info" },
      sinks: {
        display: (event) => display.push(event.line),
        file: (event) => file.push(event.line),
        export: (event) => exported.push(event.line),
      },
    });
    for (const line of ["[DEBUG] probe", "listening", "boom"])
      pipeline.ingest({ source: "ui", line, isError: line === "boom" });
    pipeline.flush();

    expect(file).toEqual(["[DEBUG] probe", "listening", "boom"]);
    expect(exported).toEqual(["listening", "boom"]);
    expect(display).toEqual(["boom"]);
  });

  it("--log-level info restores lifecycle chatter on the display tail", () => {
    const { pipeline, display } = makePipeline("info");
    for (const raw of toRaw(["ready in 412 ms", "Listening on http://localhost:3001"], "ui"))
      pipeline.ingest(raw);
    pipeline.flush();

    expect(display).toHaveLength(2);
  });

  it("DEBUG shows everything on the display tail", () => {
    const { pipeline, display } = makePipeline("debug");
    for (const raw of [...toRaw(BANNER_BLOCK, "ui"), ...toRaw(RSPACK_CHATTER, "host")])
      pipeline.ingest(raw);
    pipeline.flush();

    expect(display).toHaveLength(BANNER_BLOCK.length + RSPACK_CHATTER.length);
  });

  it("clean quit exit lines never reach the display tail and export carries no [ERR] prefix", () => {
    const { pipeline, display, exported } = makePipeline();
    for (const raw of toRaw(["Process exited after ready (exit code: 0)"], "api", true))
      pipeline.ingest(raw);
    for (const raw of toRaw(["Process exited after ready (exit code: 0)"], "ui", true))
      pipeline.ingest(raw);
    pipeline.flush();

    expect(display).toHaveLength(0);
    expect(exported).toHaveLength(0);
  });

  it("normalizes continuation lines across ingest boundaries within one source", () => {
    const { pipeline, file } = makePipeline();
    for (const line of EFFECT_LOGGER_OBJECT) pipeline.ingest({ source: "api", line });
    pipeline.flush();

    expect(file).toHaveLength(1);
    expect(file[0]).toContain("Request context");
    expect(file[0]).toContain("}");
  });

  it("separates multi-line blocks per source", () => {
    const { pipeline, file } = makePipeline();
    pipeline.ingest({ source: "api", line: "[INFO] (api) Request context" });
    pipeline.ingest({ source: "ui", line: "ready in 412 ms" });
    pipeline.ingest({ source: "api", line: "{" });
    pipeline.ingest({ source: "api", line: '  "a": 1' });
    pipeline.ingest({ source: "api", line: "}" });
    pipeline.flush();

    expect(file).toEqual(['[INFO] (api) Request context\n{\n  "a": 1\n}', "ready in 412 ms"]);
  });

  it("flushSource drains one source's pending event without touching others", () => {
    const { pipeline, file, display } = makePipeline();
    pipeline.ingest({ source: "host", line: "Loading host from https://cdn/host..." });
    pipeline.ingest({ source: "ui", line: "starting" });

    // events complete one line late, per source — both are still pending
    expect(file).toEqual([]);
    pipeline.flushSource("ui");
    expect(file).toEqual(["starting"]);
    pipeline.flushSource("host");
    expect(file).toEqual(["starting", "Loading host from https://cdn/host..."]);
    // info-level is filtered from the display at the default warn level
    expect(display).toHaveLength(0);

    pipeline.flushSource("host");
    expect(file).toHaveLength(2);
  });

  it("an error-classified failure line drains its source's pending buffer and reaches the display tail", () => {
    const { pipeline, file, display, exported } = makePipeline();
    pipeline.ingest({ source: "host", line: "Loading host from https://cdn/host..." });
    pipeline.ingest({
      source: "host",
      line: "Failed to start: load host module — origin down",
      isError: true,
    });
    pipeline.flushSource("host");

    expect(file).toHaveLength(2);
    expect(file[1]).toContain("Failed to start");
    expect(display.map((d) => d.line)).toEqual(["Failed to start: load host module — origin down"]);
    expect(exported).toEqual(["Failed to start: load host module — origin down"]);
  });

  it("browser events carry kind and url through the normalizer to the sinks", () => {
    const events: LogEvent[] = [];
    const pipeline = createLogPipeline({
      thresholds: { file: "debug", display: "warn", export: "warn" },
      sinks: {
        display: () => {},
        file: (event) => events.push(event),
        export: () => {},
      },
    });
    pipeline.ingest({
      source: "browser",
      line: "/counter: TypeError: nope",
      level: "error",
      kind: "browser",
      url: "http://localhost:3000/counter",
    });
    pipeline.flushSource("browser");

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: "browser",
      kind: "browser",
      url: "http://localhost:3000/counter",
      level: "error",
      line: "/counter: TypeError: nope",
    });
  });

  it("kind and url survive the one-line delay across sources", () => {
    const events: LogEvent[] = [];
    const pipeline = createLogPipeline({
      thresholds: { file: "debug", display: "warn", export: "warn" },
      sinks: {
        display: () => {},
        file: (event) => events.push(event),
        export: () => {},
      },
    });
    pipeline.ingest({ source: "ui", line: "starting" });
    pipeline.ingest({
      source: "browser",
      line: "/: boom",
      level: "error",
      kind: "browser",
      url: "http://localhost:3000/",
    });
    pipeline.flushSource("browser");
    pipeline.flushSource("ui");

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      source: "browser",
      kind: "browser",
      url: "http://localhost:3000/",
    });
    expect(events[1]).toMatchObject({ source: "ui", kind: "unit", url: undefined });
  });
});

describe("trace ids (#1701)", () => {
  it("classifyEvent carries the trace id through to the event", () => {
    const event = classifyEvent({
      source: "browser",
      line: "hydration mismatch",
      traceId: "ab12cd34",
    });
    expect(event.traceId).toBe("ab12cd34");
  });

  it("an event without a trace id leaves the field absent — old lines parse", () => {
    const event = classifyEvent({ source: "host", line: "listening" });
    expect(event.traceId).toBeUndefined();
  });
});
