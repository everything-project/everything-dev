import { Effect, Layer, Logger, References } from "effect";

export type WireLevel = "error" | "warn" | "info" | "debug";

export interface WireEvent {
  source: string;
  line: string;
  level: WireLevel;
  timestamp: number;
}

export interface WireTargets {
  file: (event: WireEvent) => void;
  export: (event: WireEvent) => void;
}

const BUFFER_LIMIT = 500;

let armed = false;
let sink: ((event: WireEvent) => void) | null = null;
let buffered: WireEvent[] = [];

export const armLogCapture = (): void => {
  armed = true;
};

export const disarmLogCapture = (): void => {
  armed = false;
  buffered = [];
};

const printImmediate = (event: WireEvent): void => {
  const line =
    event.level === "info" || event.level === "debug"
      ? event.line
      : `[${event.level.toUpperCase()}] ${event.line}`;
  console.log(line);
};

const levelOf = (effectLevel: string): WireLevel => {
  if (effectLevel === "Fatal" || effectLevel === "Error") return "error";
  if (effectLevel === "Warn") return "warn";
  if (effectLevel === "Info") return "info";
  return "debug";
};

const messageOf = (message: unknown): string =>
  Array.isArray(message) ? message.map(String).join(" ") : String(message);

export const makeEffectLogger = (source = "bos"): Logger.Logger<unknown, void> =>
  Logger.make<unknown, void>((options: Logger.Options<unknown>) => {
    const event: WireEvent = {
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
      if (event.level === "warn" || event.level === "error") printImmediate(event);
      return;
    }
    printImmediate(event);
  });

export const attachLogSink = (ingest: (event: WireEvent) => void, targets: WireTargets): void => {
  sink = ingest;
  const pending = buffered;
  buffered = [];
  for (const event of pending) {
    targets.file(event);
    targets.export(event);
  }
};

export const detachLogSink = (): void => {
  sink = null;
};

export interface EffectLogWireOptions {
  source?: string;
  minimum?: "Fatal" | "Error" | "Warn" | "Info" | "Debug" | "Trace";
}

export const effectLogWireLayer = (options?: EffectLogWireOptions): Layer.Layer<never> => {
  const loggerLayer = Logger.layer([Effect.succeed(makeEffectLogger(options?.source))]);
  return options?.minimum
    ? Layer.mergeAll(loggerLayer, Layer.succeed(References.MinimumLogLevel, options.minimum))
    : loggerLayer;
};
