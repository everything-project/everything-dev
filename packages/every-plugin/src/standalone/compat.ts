import { Effect } from "effect";
import { CompatRefused } from "./errors";

export interface CompatRange {
  readonly effect: string;
  readonly orpc: string;
}

/**
 * What this SDK build supports, kept level with every-plugin's own dependency
 * pins — the lockstep discipline means a consumer's installed effect IS the
 * one this build shipped against (ADR 0037's shared-singleton model), so the
 * SDK's supported range is the installed range. Bump here when the lockstep
 * bumps.
 */
export const SUPPORTED_COMPAT: CompatRange = {
  effect: "^4.1.0",
  orpc: "^2.0.0-beta",
};

const majorOf = (version: string): number => {
  const match = /(\d+)/.exec(version);
  return match ? Number(match[1]) : Number.NaN;
};

export const compatSatisfied = (supported: string, required: string): boolean =>
  majorOf(supported) === majorOf(required);

export const gateCompat = (
  ref: string,
  required: CompatRange,
): Effect.Effect<void, CompatRefused> =>
  Effect.gen(function* () {
    const gates: Array<[string, string, string]> = [
      ["effect", SUPPORTED_COMPAT.effect, required.effect],
      ["orpc", SUPPORTED_COMPAT.orpc, required.orpc],
    ];
    for (const [dependency, supported, range] of gates) {
      if (!compatSatisfied(supported, range)) {
        return yield* new CompatRefused({
          ref,
          dependency,
          supported,
          required: range,
        });
      }
    }
  });
