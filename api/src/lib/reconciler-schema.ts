import { Context, type Effect } from "effect";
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
      convergingSince: z.string().optional(),
    }),
  ),
});

export interface NamespaceReconcileState {
  readonly account: string;
  readonly gateway: string;
  readonly stage: string;
  ring?: number | undefined;
  lastSeenDigest: string | undefined;
  convergedDigest: string | undefined;
  bootAssumed: boolean;
  drift: { reason: string; at: string } | undefined;
  stageUrl: string | undefined;
  lastCheckedAt: string | undefined;
  lastConvergedAt: string | undefined;
  healthySince: string | undefined;
  waitingOnRing: number | undefined;
  /** Set while an adapter deploy for this namespace is in flight — the fleet
   * console's `converging` state reads it; cleared when the deploy settles. */
  convergingSince: string | undefined;
}

export interface ReconcilerStatusSnapshot {
  readonly enabled: boolean;
  readonly pollIntervalMs: number;
  readonly namespaces: NamespaceReconcileState[];
}

export const DEFAULT_POLL_INTERVAL_MS = 15000;

export class ReconcilerService extends Context.Service<
  ReconcilerService,
  {
    status: () => Effect.Effect<ReconcilerStatusSnapshot>;
    tick: () => Effect.Effect<ReconcilerStatusSnapshot>;
  }
>()("api/ReconcilerService") {}
