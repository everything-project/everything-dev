import type { OverrideSection } from "../../contract";
import type { StarterLevel } from "../../types";

export const STARTER_LEVELS: readonly StarterLevel[] = ["simple", "advanced"];

export const STARTER_COMPOSITIONS = ["ui", "ui+api", "full"] as const;
export type StarterComposition = (typeof STARTER_COMPOSITIONS)[number];

export type StarterOverrideSection = Extract<OverrideSection, "ui" | "api" | "host" | "plugins">;

export function starterCompositionOverrides(
  composition: StarterComposition,
): StarterOverrideSection[] {
  switch (composition) {
    case "ui":
      return ["ui"];
    case "ui+api":
      return ["ui", "api"];
    case "full":
      return ["ui", "api", "host", "plugins"];
  }
}

export const starterCompositionKey = (
  level: StarterLevel,
  composition: StarterComposition,
): string => `${level}-${composition}`;

export const STARTER_LOCK_MATRIX: readonly {
  level: StarterLevel;
  composition: StarterComposition;
  key: string;
}[] = STARTER_LEVELS.flatMap((level) =>
  STARTER_COMPOSITIONS.map((composition) => ({
    level,
    composition,
    key: starterCompositionKey(level, composition),
  })),
);

/** The composition a spawned child's override set resolves to, or undefined
 * when the overrides name no prebuilt lock (the caller falls back to live
 * resolution with a notice). */
export function compositionFromOverrides(
  overrides: readonly OverrideSection[],
): StarterComposition | undefined {
  const signature = [...overrides].sort().join("+");
  switch (signature) {
    case "ui":
      return "ui";
    case "api+ui":
      return "ui+api";
    case "api+host+plugins+ui":
      return "full";
    default:
      return undefined;
  }
}
