import { readDevLatestEvents } from "../dev/logs";

/**
 * Recent errors/warnings per unit, off the dev log wire (ADR 0080 L1).
 */

export interface UnitError {
  readonly source: string;
  readonly line: string;
  readonly level: "error" | "warn";
  readonly timestamp: number;
}

export async function recentUnitErrors(
  projectDir: string,
  opts: { tail?: number } = {},
): Promise<UnitError[]> {
  const events = await readDevLatestEvents(projectDir, { tail: opts.tail });
  return events
    .filter((event) => event.level === "error" || event.level === "warn")
    .slice(-(opts.tail ?? 20))
    .map((event) => ({
      source: event.source,
      line: event.line,
      level: event.level === "error" ? "error" : "warn",
      timestamp: event.timestamp,
    }));
}
