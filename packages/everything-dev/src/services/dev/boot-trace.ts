import { appendFileSync } from "node:fs";
import { getProcessEnv } from "../../env/process-env";

export interface BootConformTrace {
  emit(action: string, params?: string[], state?: Record<string, unknown>): void;
}

export function bootConformTrace(): BootConformTrace {
  const path = getProcessEnv("BOS_CONFORM_BOOT_TRACE") ?? "";
  if (!path) return { emit() {} };
  return {
    emit(action, params = [], state = undefined) {
      const hasParams = params.length > 0;
      appendFileSync(
        path,
        `${JSON.stringify({
          action,
          ...(hasParams ? { params } : {}),
          ...(state ? { state } : {}),
        })}\n`,
      );
    },
  };
}
