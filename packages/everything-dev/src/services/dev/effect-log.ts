import type { Layer } from "effect";
import {
  armCapture,
  attachSink,
  detachSink,
  disarmCapture,
  flushHeldOutput,
  holdOutput,
  Logging,
  type LoggingEvent,
} from "every-plugin/logging";
import {
  classifyEvent,
  type EffectLogLevel,
  type LogEvent,
  type LogLevel,
  type RawLogLine,
  resolveLogLevel,
  toEffectLogLevel,
} from "./logs";

export interface EffectLogTargets {
  file: (event: LogEvent) => void;
  export: (event: LogEvent) => void;
}

let flagLevel: LogLevel | null = null;

export const setPipelineLogLevel = (level: LogLevel): void => {
  flagLevel = level;
};

export const pipelineLogLevel = (): LogLevel => flagLevel ?? resolveLogLevel();

export const attachEffectLogSink = (
  ingest: (raw: RawLogLine) => void,
  targets: EffectLogTargets,
): void => {
  const asRaw = (event: LoggingEvent): RawLogLine => ({
    source: event.source,
    line: event.line,
    level: event.level,
    timestamp: event.timestamp,
  });
  attachSink((event) => ingest(asRaw(event)), {
    file: (event) => targets.file(classifyEvent(asRaw(event))),
    export: (event) => targets.export(classifyEvent(asRaw(event))),
  });
};

export const detachEffectLogSink: () => void = detachSink;
export const disarmEffectLogCapture: () => void = disarmCapture;
export const armEffectLogCapture: () => void = armCapture;
export const holdEffectLogOutput: () => void = holdOutput;
export const flushHeldEffectLogOutput: () => void = flushHeldOutput;

export const effectLogLayer = (minimum?: EffectLogLevel): Layer.Layer<never> =>
  Logging.layer({ source: "bos", minimum: minimum ?? "Info" });

export const pipelineEffectLogLayer = (): Layer.Layer<never> =>
  Logging.layer({ source: "bos", minimum: toEffectLogLevel(pipelineLogLevel()) });
