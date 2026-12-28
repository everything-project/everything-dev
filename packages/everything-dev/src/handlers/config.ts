import { join } from "node:path";
import process from "node:process";
import { Effect } from "effect";
import { localConfigEntryPath, readAuthoredConfigInput } from "../config";
import type { BosConfigResult } from "../contract";
import { decodeBosConfig } from "../services/resolution/parse";
import { resolveConfigComposableEntries } from "../services/resolution/load";
import { ResolutionSessionService, walkExtendsChain } from "../services/resolution/session";
import type { BosConfig, BosConfigInput } from "../types";
import { saveBosConfig } from "../utils/save-config";
import type { BosBuilder } from "./shared";

export function registerConfig(builder: BosBuilder) {
  return {
    config: builder.config.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      if (input.full) {
        return buildConfigResult(session?.config ?? null, true);
      }

      const localConfig = yield* Effect.promise(() => readAuthoredConfigInput(session?.root));
      return buildConfigResult(localConfig, false);
    }),
  };
}

function buildConfigResult(
  bosConfig: BosConfigInput | BosConfig | null,
  full = false,
): BosConfigResult {
  const packages =
    bosConfig?.app && typeof bosConfig.app === "object" ? Object.keys(bosConfig.app) : [];
  const remotes = packages.filter((name) => name !== "host");

  return {
    config: bosConfig ?? null,
    packages,
    remotes,
    full,
  };
}

export async function resolveRemoteConfigChain(
  accountId: string,
  gatewayId: string,
  registry?: string,
): Promise<BosConfig> {
  const { config: merged } = await walkExtendsChain(`bos://${accountId}/${gatewayId}`, {
    env: "production",
    registry,
    visit: async () => {},
  });

  return resolveConfigComposableEntries(decodeBosConfig(merged), process.cwd(), "production");
}
