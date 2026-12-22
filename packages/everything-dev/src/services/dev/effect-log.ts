import { Layer } from "effect";
import { Logging, type LoggingEvent } from "every-plugin/logging";
import { getProcessEnv } from "../../env/process-env";
import {
  classifyEvent,
  type EffectLogLevel,
  type LogEvent,
  type LogLevel,
  type LogLevelEnv,
  type RawLogLine,
  resolveLogLevel,
  toEffectLogLevel,
} from "./logs";

interface EffectLogTargets {
  file: (event: LogEvent) => void;
  export: (event: LogEvent) => void;
}

let flagLevel: LogLevel | null = null;

export const setPipelineLogLevel = (level: LogLevel): void => {
  flagLevel = level;
};

export const pipelineLogLevel = (): LogLevel => flagLevel ?? resolveLogLevel();

export const resolveDevLogLevel = (flag?: LogLevel): LogLevel =>
  resolveLogLevel(
    { BOS_LOG_LEVEL: getProcessEnv("BOS_LOG_LEVEL"), DEBUG: getProcessEnv("DEBUG") } as LogLevelEnv,
    flag,
  );

export const attachEffectLogSink = (
  ingest: (raw: RawLogLine) => void,
  targets: EffectLogTargets,
): void => {
  const asLogEvent = (event: LoggingEvent): LogEvent =>
    classifyEvent({
      source: event.source,
      line: event.line,
      level: event.level,
      timestamp: event.timestamp,
    });
  Logging.attachSink(
    (event) =>
      ingest({
        source: event.source,
        line: event.line,
        level: event.level,
        timestamp: event.timestamp,
      }),
    {
      file: (event) => targets.file(asLogEvent(event)),
      export: (event) => targets.export(asLogEvent(event)),
    },
  );
};

export const detachEffectLogSink: () => void = Logging.detachSink;
export const captureEffectLog: () => void = Logging.capture;
export const flushCapturedEffectLog: () => void = Logging.flush;

export const effectLogLayer = (minimum?: EffectLogLevel): Layer.Layer<never> =>
  Logging.layer({ source: "bos", minimum: minimum ?? "Info" });

export const pipelineEffectLogLayer: Layer.Layer<never> = Layer.suspend(() =>
  Logging.layer({ source: "bos", minimum: toEffectLogLevel(pipelineLogLevel()) }),
);
