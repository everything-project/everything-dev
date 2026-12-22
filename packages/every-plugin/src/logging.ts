import { Effect, Layer, Logger, References } from "effect";

export type LoggingLevel = "error" | "warn" | "info" | "debug";

export interface LoggingEvent {
  source: string;
  line: string;
  level: LoggingLevel;
  timestamp: number;
}

export interface LoggingTargets {
  file: (event: LoggingEvent) => void;
  export: (event: LoggingEvent) => void;
}

const BUFFER_LIMIT = 500;

let sink: ((event: LoggingEvent) => void) | null = null;
let captured: LoggingEvent[] = [];
let held: LoggingEvent[] = [];
let capturing = false;

const printImmediate = (event: LoggingEvent): void => {
  const line =
    event.level === "info" || event.level === "debug"
      ? event.line
      : `[${event.level.toUpperCase()}] ${event.line}`;
  console.log(line);
};

const LEVEL_OF: Record<string, LoggingLevel> = {
  Fatal: "error",
  Error: "error",
  Warn: "warn",
  Info: "info",
};

const messageOf = (message: unknown): string =>
  Array.isArray(message) ? message.map(String).join(" ") : String(message);

const makeLogger = (source = "bos"): Logger.Logger<unknown, void> =>
  Logger.make((options) => {
    const event: LoggingEvent = {
      source,
      line: messageOf(options.message),
      level: LEVEL_OF[options.logLevel] ?? "debug",
      timestamp: options.date.getTime(),
    };
    deliver(event);
  });

const deliver = (event: LoggingEvent): void => {
  if (sink) {
    sink(event);
    return;
  }
  if (capturing) {
    if (captured.length < BUFFER_LIMIT) captured.push(event);
    if (event.level === "warn" || event.level === "error") held.push(event);
    return;
  }
  printImmediate(event);
};

export interface LoggingLayerOptions {
  source?: string;
  minimum?: "Fatal" | "Error" | "Warn" | "Info" | "Debug" | "Trace";
}

export const Logging = {
  layer: (options?: LoggingLayerOptions): Layer.Layer<never> => {
    const loggerLayer = Logger.layer([Effect.succeed(makeLogger(options?.source))]);
    return options?.minimum
      ? Layer.mergeAll(loggerLayer, Layer.succeed(References.MinimumLogLevel, options.minimum))
      : loggerLayer;
  },

  /** KEEP: the same funnel the Effect logger uses — sinks, capture, and the console fallback apply identically. */
  emit: (event: LoggingEvent): void => deliver(event),

  capture: (): void => {
    capturing = true;
  },

  flush: (): void => {
    capturing = false;
    const pending = held;
    held = [];
    for (const event of pending) printImmediate(event);
  },

  attachSink: (ingest: (event: LoggingEvent) => void, targets: LoggingTargets): void => {
    sink = ingest;
    const pending = captured;
    captured = [];
    for (const event of pending) {
      targets.file(event);
      targets.export(event);
    }
  },

  detachSink: (): void => {
    sink = null;
  },
};
