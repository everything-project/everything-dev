import type { Layer } from "effect";
import {
  armLogCapture,
  attachLogSink,
  detachLogSink,
  disarmLogCapture,
  effectLogWireLayer,
  type WireEvent,
} from "every-plugin/log-wire";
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
  const asRaw = (event: WireEvent): RawLogLine => ({
    source: event.source,
    line: event.line,
    level: event.level,
    timestamp: event.timestamp,
  });
  attachLogSink((event) => ingest(asRaw(event)), {
    file: (event) => targets.file(classifyEvent(asRaw(event))),
    export: (event) => targets.export(classifyEvent(asRaw(event))),
  });
};

export const detachEffectLogSink: () => void = detachLogSink;
export const disarmEffectLogCapture: () => void = disarmLogCapture;
export const armEffectLogCapture: () => void = armLogCapture;

export const effectLogLayer = (minimum?: EffectLogLevel): Layer.Layer<never> =>
  effectLogWireLayer({ source: "bos", minimum: minimum ?? "Info" });

export const pipelineEffectLogLayer = (): Layer.Layer<never> =>
  effectLogWireLayer({ source: "bos", minimum: toEffectLogLevel(pipelineLogLevel()) });
