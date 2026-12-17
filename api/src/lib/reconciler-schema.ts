import { z } from "zod";

export const ReconcilerStatusSchema = z.object({
  enabled: z.boolean(),
  pollIntervalMs: z.number().int(),
  namespaces: z.array(
    z.object({
      account: z.string(),
      gateway: z.string(),
      stage: z.string(),
      lastSeenDigest: z.string().optional(),
      convergedDigest: z.string().optional(),
      bootAssumed: z.boolean(),
      drift: z
        .object({
          reason: z.string(),
          at: z.string(),
        })
        .optional(),
      stageUrl: z.string().optional(),
      lastCheckedAt: z.string().optional(),
      lastConvergedAt: z.string().optional(),
      ring: z.number().int().optional(),
      healthySince: z.string().optional(),
      waitingOnRing: z.number().int().optional(),
    }),
  ),
});
