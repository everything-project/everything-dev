import "@orpc/openapi/extensions/route";
import { oc } from "@orpc/contract";
import { z } from "zod";

export const CONTRACT_FINGERPRINT = "vault/contract@1";

export const contract = oc.router({
  put: oc
    .route({ method: "POST", path: "/values/{key}", summary: "Store a value" })
    .input(z.object({ key: z.string().min(1), value: z.unknown() }))
    .output(z.object({ key: z.string() }))
    .errors({
      VALUE_REJECTED: { status: 422, message: "Value rejected" },
    }),

  get: oc
    .route({ method: "GET", path: "/values/{key}", summary: "Read a value" })
    .input(z.object({ key: z.string() }))
    .output(z.object({ key: z.string(), value: z.unknown() }))
    .errors({
      KEY_NOT_FOUND: { status: 404, message: "No such key" },
    }),

  keys: oc
    .route({ method: "GET", path: "/values", summary: "List keys" })
    .output(z.object({ keys: z.array(z.string()) })),
});
