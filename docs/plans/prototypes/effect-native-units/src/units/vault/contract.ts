import "@orpc/openapi/extensions/route";
import { eventIterator, oc } from "@orpc/contract";
import { z } from "zod";

export const SecretSchema = z.object({
  key: z.string(),
  value: z.string(),
  setBy: z.string(),
});

export const contract = oc.router({
  ping: oc
    .route({ method: "GET", path: "/ping", summary: "Health check" })
    .output(
      z.object({
        ok: z.literal(true),
        unit: z.literal("vault"),
        timestamp: z.number(),
      }),
    ),

  putSecret: oc
    .route({ method: "POST", path: "/secrets/{key}" })
    .input(z.object({ key: z.string().min(1), value: z.string().min(1) }))
    .output(SecretSchema)
    .errors({ SECRET_REJECTED: { status: 422, message: "Secret value rejected" } }),

  deleteSecret: oc
    .route({ method: "DELETE", path: "/secrets/{key}" })
    .input(z.object({ key: z.string() }))
    .output(z.object({ deleted: z.boolean() }))
    .errors({ SECRET_NOT_FOUND: { status: 404, message: "No such secret" } }),

  getSecret: oc
    .route({ method: "GET", path: "/secrets/{key}" })
    .input(z.object({ key: z.string() }))
    .output(SecretSchema)
    .errors({ SECRET_NOT_FOUND: { status: 404, message: "No such secret" } }),

  listSecrets: oc
    .route({ method: "GET", path: "/secrets" })
    .output(z.object({ keys: z.array(z.string()) })),

  /** Simulated change stream — demonstrates eventIterator across both carriers. */
  watchChanges: oc
    .route({ method: "GET", path: "/secrets/watch" })
    .input(z.object({ max: z.number().int().min(1).max(10).default(3) }))
    .output(eventIterator(z.object({ key: z.string(), seq: z.number() }))),

  /** The managed-surface demo: this one takes the unit down; the supervisor reacts. */
  crash: oc
    .route({ method: "POST", path: "/crash" })
    .output(z.object({ ok: z.literal(true) })),
});

export type ContractType = typeof contract;
