import { createRequire } from "node:module";
import { Effect } from "effect";
import { CompatRefused } from "./errors";

export interface CompatRange {
  readonly effect: string;
  readonly orpc: string;
}

const majorOf = (version: string): number => {
  const match = /(\d+)/.exec(version);
  return match ? Number(match[1]) : Number.NaN;
};

export const compatSatisfied = (supported: string, required: string): boolean =>
  majorOf(supported) === majorOf(required);

const installedVersionOf = (packageName: string): string => {
  const require = createRequire(import.meta.url);
  const manifest = require(`${packageName}/package.json`) as { version?: string };
  return manifest.version ?? "unknown";
};

export const gateCompat = (
  ref: string,
  required: CompatRange,
): Effect.Effect<void, CompatRefused> =>
  Effect.gen(function* () {
    const gates: Array<[string, string, string]> = [
      ["effect", installedVersionOf("effect"), required.effect],
      ["@orpc/contract", installedVersionOf("@orpc/contract"), required.orpc],
    ];
    for (const [dependency, installed, range] of gates) {
      if (!compatSatisfied(installed, range)) {
        return yield* new CompatRefused({
          ref,
          dependency,
          supported: installed,
          required: range,
        });
      }
    }
  });
