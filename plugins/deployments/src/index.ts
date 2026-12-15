import { Context, Effect, Result } from "effect";
import { createPlugin } from "every-plugin";
import { z } from "zod";
import { deploymentsContract } from "./contract";
import { StageOrchestrator, StageOrchestratorLive } from "./service";

const variablesSchema = z.object({
  substrate: z.enum(["docker", "fly"]).default("docker").describe("Hosting substrate"),
  region: z.string().optional().describe("Substrate region (default: FLY_REGION, else iad)"),
  data: z
    .enum(["pglite", "neon"])
    .default("pglite")
    .describe(
      "Stage data — pglite in-machine, or a Neon project per stage (needs NEON_API_KEY in the runtime environment)",
    ),
  neonOrgId: z.string().optional().describe("Neon organization id (data: neon)"),
});

const secretsSchema = z.object({
  FLY_API_TOKEN: z
    .string()
    .optional()
    .describe(
      "Fly org token the stage orchestrator deploys with (fly tokens create org) — required on the fly substrate; set on the runtime service's environment",
    ),
  NEON_API_KEY: z
    .string()
    .optional()
    .describe("Neon API key provisioning per-stage Api/Auth branches (variables.data: neon)"),
  NEON_ORG_ID: z
    .string()
    .optional()
    .describe("Neon organization the per-stage projects land in (variables.data: neon)"),
  CLOUDFLARE_API_TOKEN: z
    .string()
    .optional()
    .describe(
      "Cloudflare token publishing stage DNS under the own zone (custom stage domains) — the fly substrate reads it from the runtime environment",
    ),
});

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export default createPlugin({
  variables: variablesSchema,
  secrets: secretsSchema,
  contract: deploymentsContract,
  warnings: (config) => {
    const messages: string[] = [];
    if (config.variables.substrate === "fly" && !config.secrets.FLY_API_TOKEN) {
      messages.push(
        "Declared secret FLY_API_TOKEN is not set — Fly stage deploys are disabled — mint one with `bos stage credentials --mint` and set it on the runtime service's environment",
      );
    }
    if (config.variables.data === "neon" && !config.secrets.NEON_API_KEY) {
      messages.push(
        "Declared secret NEON_API_KEY is not set — per-stage Neon projects are disabled — mint one with `bos stage credentials --mint` and set it on the runtime service's environment",
      );
    }
    return messages;
  },
  initialize: (config) =>
    Effect.succeed(
      StageOrchestratorLive({
        substrate: config.variables.substrate,
        region: config.variables.region,
        data: config.variables.data,
        neonOrgId: config.variables.neonOrgId,
        flyApiToken: config.secrets.FLY_API_TOKEN,
      }),
    ),
  createRouter: (builder) => ({
    deploy: builder.deploy.effect(function* ({ input, context }) {
      const orchestrator = Context.get(context["effect/context"], StageOrchestrator);
      const deployed = yield* Effect.result(orchestrator.deploy(input));
      if (Result.isFailure(deployed)) {
        return {
          status: "error" as const,
          stage: input.stage,
          error: describeError(deployed.failure),
        };
      }
      return {
        status: "deployed" as const,
        stage: deployed.success.stage,
        url: deployed.success.url,
      };
    }),

    status: builder.status.effect(function* ({ input, context }) {
      const orchestrator = Context.get(context["effect/context"], StageOrchestrator);
      const snapshot = yield* Effect.result(orchestrator.current(input.stage));
      if (Result.isFailure(snapshot)) {
        return {
          status: "error" as const,
          stage: input.stage,
          error: describeError(snapshot.failure),
        };
      }
      return {
        status: snapshot.success.running ? ("running" as const) : ("stopped" as const),
        stage: input.stage,
        url: snapshot.success.url,
        image: snapshot.success.image,
      };
    }),

    destroy: builder.destroy.effect(function* ({ input, context }) {
      const orchestrator = Context.get(context["effect/context"], StageOrchestrator);
      const destroyed = yield* Effect.result(orchestrator.destroy(input.stage));
      if (Result.isFailure(destroyed)) {
        if ((destroyed.failure as { _tag?: string })._tag === "InstanceNotFound") {
          return { status: "not-found" as const, stage: input.stage };
        }
        return {
          status: "error" as const,
          stage: input.stage,
          error: describeError(destroyed.failure),
        };
      }
      return { status: "destroyed" as const, stage: input.stage };
    }),
  }),
});
