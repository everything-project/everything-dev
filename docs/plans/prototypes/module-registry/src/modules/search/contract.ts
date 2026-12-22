import "@orpc/openapi/extensions/route";
import { oc } from "@orpc/contract";
import { z } from "zod";

/** The contract fingerprint the publisher's train pins into the record. */
export const CONTRACT_FINGERPRINT = "search/contract@1";

const DocSchema = z.object({
  id: z.string(),
  title: z.string(),
  score: z.number(),
});

export const contract = oc.router({
  query: oc
    .route({ method: "POST", path: "/query", summary: "Search the index" })
    .input(
      z.object({
        q: z.string().min(1),
        limit: z.number().int().min(1).max(25).default(5),
      }),
    )
    .output(z.array(DocSchema))
    .errors({
      QUOTA_EXCEEDED: { status: 429, message: "Query quota exceeded" },
    }),

  stats: oc
    .route({ method: "GET", path: "/stats", summary: "Index size" })
    .output(z.object({ docs: z.number() })),
});
