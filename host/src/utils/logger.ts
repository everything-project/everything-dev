import { Logging } from "every-plugin/logging";

/**
 * The host's one logging façade: every line goes through the every-plugin
 * logging funnel (`Logging.emit`), the same sink/capture/console path the
 * Effect-side `Effect.log*` calls take via `Logging.layer({ source: "host" })`.
 * Two façades in one process were a drift source — the console wrapper and
 * the Effect plane printed the same facts with different shapes, and the
 * capture window (the deploy smoke's stdout evidence) saw only one of them.
 */
const emit = (level: "debug" | "info" | "warn" | "error", args: unknown[]): void => {
  const line = args.map(String).join(" ");
  Logging.emit({ source: "host", line, level, timestamp: Date.now() });
};

export const logger = {
  debug: (...args: unknown[]) => emit("debug", args),
  info: (...args: unknown[]) => emit("info", args),
  warn: (...args: unknown[]) => emit("warn", args),
  error: (...args: unknown[]) => emit("error", args),
};
