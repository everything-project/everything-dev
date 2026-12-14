import "@orpc/openapi/extensions/route";
import { oc } from "@orpc/contract";
import { z } from "zod";

export const contract = oc.router({
  ping: oc
    .route({ method: "GET", path: "/ping", summary: "Health check" })
    .output(
      z.object({
        ok: z.literal(true),
        unit: z.literal("orchestrator"),
        timestamp: z.number(),
      }),
    ),

  deploy: oc
    .route({ method: "POST", path: "/deployments" })
    .input(z.object({ stage: z.string().min(1) }))
    .output(
      z.object({
        deploymentId: z.string(),
        stage: z.string(),
        tokenKey: z.string(),
        viaCarrier: z.string(),
      }),
    )
    .errors({ DEPLOY_BLOCKED: { status: 409, message: "Deploy blocked" } }),

  status: oc
    .route({ method: "GET", path: "/deployments" })
    .output(
      z.object({
        deployments: z.array(
          z.object({
            deploymentId: z.string(),
            stage: z.string(),
            at: z.number(),
          }),
        ),
      }),
    ),
});

export type ContractType = typeof contract;
