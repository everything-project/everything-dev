import type { WithEffectContext } from "@orpc/experimental-effect";

/**
 * The oRPC request context every unit's handlers receive. The carrier provides
 * it per call: `feature` (who is calling), `usage`/`log` (the unit's managed
 * sinks), and `effect/context` (the unit's own services — yield* Tag).
 */
export interface UsageEvent {
  readonly unit: string;
  readonly feature: string | null;
  readonly procedure: string;
  readonly ms: number;
  readonly ts: number;
}

export interface UsageSink {
  record(event: UsageEvent): void;
}

export interface LogSink {
  (line: string): void;
}

export interface UnitContext<Services = unknown> extends WithEffectContext<Services> {
  readonly feature: string | null;
  readonly usage: UsageSink;
  readonly log: LogSink;
}

export const timedUsage =
  (usage: UsageSink, unit: string, feature: string | null, procedure: string) => {
    const started = Date.now();
    return () =>
      usage.record({ unit, feature, procedure, ms: Date.now() - started, ts: started });
  };
