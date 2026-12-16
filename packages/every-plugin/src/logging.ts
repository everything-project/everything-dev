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

let armed = false;
let sink: ((event: LoggingEvent) => void) | null = null;
let buffered: LoggingEvent[] = [];
let held: LoggingEvent[] = [];
let holding = false;

export const armCapture = (): void => {
  armed = true;
};

export const disarmCapture = (): void => {
  armed = false;
  buffered = [];
  held = [];
};

const printImmediate = (event: LoggingEvent): void => {
  const line =
    event.level === "info" || event.level === "debug"
      ? event.line
      : `[${event.level.toUpperCase()}] ${event.line}`;
  console.log(line);
};

const levelOf = (effectLevel: string): LoggingLevel => {
  if (effectLevel === "Fatal" || effectLevel === "Error") return "error";
  if (effectLevel === "Warn") return "warn";
  if (effectLevel === "Info") return "info";
  return "debug";
};

const messageOf = (message: unknown): string =>
  Array.isArray(message) ? message.map(String).join(" ") : String(message);

export const makeLogger = (source = "bos"): Logger.Logger<unknown, void> =>
  Logger.make<unknown, void>((options: Logger.Options<unknown>) => {
    const event: LoggingEvent = {
      source,
      line: messageOf(options.message),
      level: levelOf(options.logLevel),
      timestamp: options.date.getTime(),
    };
    if (sink) {
      sink(event);
      return;
    }
    if (armed) {
      if (buffered.length < BUFFER_LIMIT) buffered.push(event);
      if (holding) {
        if (event.level === "warn" || event.level === "error") held.push(event);
      } else if (event.level === "warn" || event.level === "error") {
        printImmediate(event);
      }
      return;
    }
    printImmediate(event);
  });

export const holdOutput = (): void => {
  holding = true;
};

export const flushHeldOutput = (): void => {
  holding = false;
  const pending = held;
  held = [];
  for (const event of pending) printImmediate(event);
};

export const attachSink = (
  ingest: (event: LoggingEvent) => void,
  targets: LoggingTargets,
): void => {
  sink = ingest;
  const pending = buffered;
  buffered = [];
  for (const event of pending) {
    targets.file(event);
    targets.export(event);
  }
};

export const detachSink = (): void => {
  sink = null;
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
  armCapture,
  disarmCapture,
  holdOutput,
  flushHeldOutput,
  attachSink,
  detachSink,
  makeLogger,
};
