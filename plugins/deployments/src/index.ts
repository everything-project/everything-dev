import { createPlugin } from "every-plugin";
import { z } from "zod";
import { deploymentsContract } from "./contract";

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
  createRouter: () => ({}),
});
