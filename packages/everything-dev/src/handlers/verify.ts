import { Effect } from "effect";
import { MISSING_CONFIG_MESSAGE, readAuthoredConfigInput } from "../config";
import type { VerifyResult } from "../contract";
import {
  federatedCompatChecker,
  manifestCompatChecker,
  routesParityChecker,
} from "../services/composition/checkers";
import {
  type CompositionChecker,
  type CompositionVerdict,
  checkComposition,
  declareChecker,
} from "../services/composition/verdict";
import {
  type VerifyFreshness,
  type VerifyRemoteResult,
  type VerifyReport,
  verifyReleaseFreshness,
} from "../services/deploy/verify";
import { devUiCoherenceChecks, devVersionConflictChecks } from "../services/dev/coherence";
import { resolvePublishedConfig } from "../services/registry/published";
import { ResolutionSessionService } from "../services/resolution/session";
import { verifyChain } from "../services/verify/chain";
import type { BosConfig, BosConfigInput } from "../types";
import type { BosBuilder } from "./shared";

const fail = (error: string) => ({
  status: "fail" as const,
  remotes: [] as VerifyRemoteResult[],
  error,
});

export function registerVerify(builder: BosBuilder) {
  return {
    verify: builder.verify.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const configDir = session?.root ?? process.cwd();
      const runtime = session?.runtime;
      const coherence: CompositionChecker[] = runtime
        ? [
            declareChecker(
              "declared-version-coherence",
              "boot",
              Effect.sync(() => [
                ...devUiCoherenceChecks(runtime),
                ...devVersionConflictChecks(runtime),
              ]),
            ),
          ]
        : [];

      const phase1 = yield* Effect.promise(async () => {
        let authored: BosConfig | null = null;
        try {
          authored = (await readAuthoredConfigInput()) as BosConfig | null;
        } catch (error) {
          return { fail: fail(error instanceof Error ? error.message : String(error)) };
        }
        if (!authored) {
          const account = process.env.BOS_ACCOUNT;
          const gateway = process.env.BOS_GATEWAY;
          if (!account || !gateway) return { fail: fail(MISSING_CONFIG_MESSAGE) };
          try {
            authored = (await resolvePublishedConfig(account, gateway)) as BosConfig | null;
          } catch (error) {
            return { fail: fail(error instanceof Error ? error.message : String(error)) };
          }
          if (!authored) {
            return {
              fail: fail(
                `No config found at bos://${account}/${gateway} — verify BOS_ACCOUNT/BOS_GATEWAY and that the config has been published.`,
              ),
            };
          }
        }

        const config: BosConfigInput = authored as unknown as BosConfigInput;
        const chain = await verifyChain({ config, depth: input.depth });
        const freshness = await verifyReleaseFreshness({
          config,
          ...(input.registry ? { registry: input.registry } : {}),
        });
        return {
          authored: authored as BosConfig,
          configDir,
          rot: !chain.ok,
          behind: freshness?.behind === true,
          remotes: chain.remotes,
          entries: chain.entries,
          ...(freshness ? { freshness: freshness as VerifyFreshness } : {}),
        };
      });
      if ("fail" in phase1) return phase1.fail as VerifyResult;

      const composition: CompositionVerdict = yield* checkComposition("audit", [
        ...coherence,
        manifestCompatChecker({
          authored: phase1.authored,
          configDir: phase1.configDir,
        }),
        routesParityChecker(phase1.configDir),
        federatedCompatChecker({
          authored: phase1.authored,
        }),
      ]);
      const conflict = composition.checks.some((check) => check.verdict === "violated");

      const result: VerifyResult = {
        status:
          phase1.rot || conflict
            ? ("fail" as const)
            : phase1.behind
              ? ("drift" as const)
              : ("ok" as const),
        remotes: phase1.remotes as VerifyResult["remotes"],
        ...(input.depth !== "files" ? { entries: phase1.entries as VerifyResult["entries"] } : {}),
        ...(phase1.behind && "freshness" in phase1
          ? { freshness: phase1.freshness as VerifyFreshness }
          : {}),
        composition: {
          coherent: composition.coherent,
          checks: composition.checks.map((check) => ({ ...check })),
        },
      };
      return result;
    }),
  };
}
