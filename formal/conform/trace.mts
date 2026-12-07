import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ConformTraceRecorder {
  record(action: string, params?: Array<string | number>, state?: Record<string, unknown>): void;
  close(): void;
}

export function createTraceRecorder(path: string): ConformTraceRecorder {
  if (!path) return { record() {}, close() {} };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{}\n");
  return {
    record(action, params = [], state?: Record<string, unknown>) {
      const hasParams = params.length > 0;
      appendFileSync(
        path,
        `${JSON.stringify({ action, ...(hasParams ? { params } : {}), ...(state ? { state } : {}) })}\n`,
      );
    },
    close() {},
  };
}
