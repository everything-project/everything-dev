import "@orpc/openapi/extensions/route";
import { asyncIteratorObject, oc } from "@orpc/contract";
import {
  BAD_REQUEST,
  CONNECTION_ERROR,
  FORBIDDEN,
  NOT_FOUND,
  UNAUTHORIZED,
} from "every-plugin/errors";
import { z } from "zod";
import { ListDeploysInputSchema, ListDeploysOutputSchema } from "./lib/deploy-history";
import { FleetViewSchema } from "./lib/fleet";
import { ReconcilerStatusSchema } from "./lib/reconciler-schema";

const ErrorTestKindSchema = z.enum([
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "bad_request",
  "internal",
]);

const NodeBindingSchema = z.object({
  hostname: z
    .string()
    .min(1)
    .describe(
      "Full node hostname (a bare slug is completed against the gateway domain by the host resolver)",
    ),
  tenantId: z.string().describe("The binding row id"),
  accountId: z.string().describe("The node's runtime account"),
  allowUiOverrides: z.boolean(),
  allowBackendOverrides: z.boolean(),
  allowSsr: z.boolean(),
  status: z.enum(["active", "pending", "suspended", "pending_deletion"]),
  parentId: z.string().uuid().nullish().describe("Nearest bound ancestor node"),
  tenancy: z.enum(["shared", "dedicated"]),
  hostingApp: z.string().nullish().describe("Fly app hosting the dedicated stage"),
  hostingUrl: z.string().nullish().describe("Public URL of the dedicated stage"),
  verificationToken: z
    .string()
    .nullish()
    .describe(
      "For a BYO domain pending proof: publish it as a TXT record at _bos-verify.<hostname>",
    ),
});

const BuildJobSchema = z.object({
  id: z.string().uuid(),
  namespace: z.string(),
  source: z.string().describe("Content-addressed source ref (the build's input)"),
  release: z.string().describe("Release pin the bundle builds against"),
  state: z.enum(["queued", "running", "succeeded", "dead-letter"]),
  leaseHeartbeatAt: z.string().nullish(),
  resultRef: z
    .string()
    .nullish()
    .describe(
      "Content-addressed bundle-set ref on success — it derives from (source, release), so identical inputs name identical outputs",
    ),
  error: z.string().nullish(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const BuildEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("enqueued"), state: z.literal("queued") }),
  z.object({ type: z.literal("leased"), state: z.literal("running") }),
  z.object({ type: z.literal("log-chunk"), ref: z.string() }),
  z.object({ type: z.literal("result"), resultRef: z.string() }),
  z.object({ type: z.literal("failed"), error: z.string() }),
]);

const BuildEventFrameSchema = z.object({
  id: z.string().describe("The event's cursor — pass it back on reconnect to resume without gaps"),
  event: BuildEventSchema,
});

const RehearsalChildInputSchema = z.object({
  account: z.string().min(1).describe("Runtime account of the managed child"),
  gateway: z.string().min(1).describe("Runtime gateway of the managed child"),
  source: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .describe("The child's content-addressed source snapshot to rebuild"),
  canary: z
    .boolean()
    .optional()
    .describe("Ring-0 (canary) cohort — gates a rebuild-required release"),
});

const RehearsalRecordSchema = z.object({
  id: z.string(),
  release: z.string(),
  upgradeClass: z.enum(["converge-only", "rebuild-required"]),
  startedAt: z.string(),
  children: z.array(
    z.object({
      account: z.string(),
      gateway: z.string(),
      namespace: z.string(),
      source: z.string(),
      canary: z.boolean(),
      jobId: z.string().uuid(),
    }),
  ),
});

const RehearsalStatusSchema = z.object({
  id: z.string(),
  release: z.string(),
  upgradeClass: z.enum(["converge-only", "rebuild-required"]),
  startedAt: z.string(),
  gate: z.object({
    fleetEligible: z.boolean(),
    allSettled: z.boolean(),
    canariesPassed: z.boolean(),
    children: z.array(
      z.object({
        namespace: z.string(),
        verdict: z.enum(["passed", "failed", "pending"]),
        flagged: z.boolean(),
        resultRef: z.string().nullish(),
        error: z.string().nullish(),
      }),
    ),
  }),
  children: z.array(
    z.object({
      account: z.string(),
      gateway: z.string(),
      namespace: z.string(),
      jobId: z.string().uuid(),
      canary: z.boolean(),
      state: z.enum(["queued", "running", "succeeded", "dead-letter"]),
      resultRef: z.string().nullish(),
      error: z.string().nullish(),
    }),
  ),
});

export const contract = oc.router({
  ping: oc.route({ method: "GET", path: "/ping" }).output(
    z.object({
      status: z.literal("ok"),
      timestamp: z.iso.datetime(),
    }),
  ),

  testError: oc
    .route({
      method: "GET",
      path: "/errors",
      summary: "Trigger a specific error kind",
      description:
        "Regression-test helper that throws the requested error kind so the host error surface can be validated.",
      tags: ["Testing"],
    })
    .input(
      z.object({
        kind: ErrorTestKindSchema.describe("Which error kind to trigger"),
      }),
    )
    .errors({ UNAUTHORIZED, FORBIDDEN, NOT_FOUND, BAD_REQUEST, CONNECTION_ERROR }),

  hosting: oc.router({
    listDeploys: oc
      .route({
        method: "GET",
        path: "/hosting/deploys",
        summary: "List deploy history",
        description:
          "One row per published deploy, resolved from the namespace's per-deploy audit manifests on the FastKV registry (public reads, any account/gateway namespace).",
        tags: ["Hosting"],
      })
      .input(ListDeploysInputSchema)
      .output(ListDeploysOutputSchema)
      .errors({ UNAUTHORIZED, CONNECTION_ERROR }),

    stages: oc.router({
      list: oc
        .route({
          method: "GET",
          path: "/hosting/stages",
          summary: "List deployed stages",
          description:
            "The stage inventory the caller manages: stages deployed through this runtime whose recorded namespace is the caller's own, a linked NEAR/custody account, or (API keys) the key's scope. The console renders this — stages are discovered, not remembered.",
          tags: ["Hosting"],
        })
        .output(
          z.object({
            stages: z.array(
              z.object({
                stage: z.string(),
                account: z.string(),
                gateway: z.string(),
                url: z.string().nullish(),
                image: z.string().nullish(),
                domain: z.string().nullish(),
                actor: z.string().nullish(),
                data: z.enum(["pglite", "neon"]),
                lastStatus: z.string(),
                lastDeployedAt: z.string(),
              }),
            ),
          }),
        )
        .errors({ UNAUTHORIZED, FORBIDDEN, CONNECTION_ERROR }),

      deploy: oc
        .route({
          method: "POST",
          path: "/hosting/stages/deploy",
          summary: "Deploy a runtime stage",
          description:
            "Converge a named stage for a namespace to an image: the universal image boots env-only (BOS_ACCOUNT/BOS_GATEWAY + vault secrets) on the hosting substrate — docker (dev/CI) or fly machines (blue/green). Image omitted resolves the namespace's latest published pointer. The namespace must be the caller's (ADR 0061), and a stage name already owned by another namespace is refused — the deploy records the namespace as the stage's owner. This is the route the deployment console calls; the reconciler runs the same adapter on its poll cadence.",
          tags: ["Hosting"],
        })
        .input(
          z.object({
            stage: z.string().min(1).describe("Stage name (the alchemy stage / fly app base)"),
            account: z.string().min(1).describe("Runtime account (BOS_ACCOUNT)"),
            gateway: z.string().min(1).describe("Runtime gateway (BOS_GATEWAY)"),
            image: z
              .string()
              .min(1)
              .optional()
              .describe("Image ref — defaults to the namespace's latest published pointer"),
            domain: z
              .string()
              .optional()
              .describe("Custom domain for the stage — DNS record + certificate + BASE_URL"),
          }),
        )
        .output(
          z.object({
            status: z.enum(["deployed", "deploying", "error"]),
            stage: z.string().optional(),
            url: z.string().optional(),
            image: z.string().optional(),
            error: z.string().optional(),
          }),
        )
        .errors({ UNAUTHORIZED, FORBIDDEN, BAD_REQUEST, CONNECTION_ERROR }),

      status: oc
        .route({
          method: "POST",
          path: "/hosting/stages/status",
          summary: "Observe a stage",
          description:
            "A stage deployed through this runtime, guarded by its recorded owner's namespace (ADR 0061) — a stage with no owner record reports not-found without probing the substrate.",
          tags: ["Hosting"],
        })
        .input(z.object({ stage: z.string().min(1) }))
        .output(
          z.object({
            status: z.enum(["running", "stopped", "not-found", "error"]),
            stage: z.string(),
            url: z.string().optional(),
            image: z.string().optional(),
            error: z.string().optional(),
          }),
        )
        .errors({ UNAUTHORIZED, FORBIDDEN, CONNECTION_ERROR }),

      destroy: oc
        .route({
          method: "POST",
          path: "/hosting/stages/destroy",
          summary: "Destroy a stage",
          description:
            "Release the stage's substrate residue (fly machines + app; docker: remove the container), guarded by the stage's recorded owner's namespace (ADR 0061) — a stage with no owner record reports not-found without touching the substrate. The ownership record survives the destroy. Binding rows are separate — remove them via /api/nodes/remove.",
          tags: ["Hosting"],
        })
        .input(z.object({ stage: z.string().min(1) }))
        .output(
          z.object({
            status: z.enum(["destroyed", "not-found", "error"]),
            stage: z.string(),
            error: z.string().optional(),
          }),
        )
        .errors({ UNAUTHORIZED, FORBIDDEN, CONNECTION_ERROR }),
    }),

    reconciler: oc
      .route({
        method: "GET",
        path: "/hosting/reconciler",
        summary: "The reconciler's convergence state",
        description:
          "Per watched namespace: the converged pointer generation vs the namespace's newest published pointer, drift with its reason, deployment-ring admission (canary/fleet soak), and whether a converge is in flight. Ring state rides ticket 01 (ADR 0079); this is the wire the fleet console reads.",
        tags: ["Hosting"],
      })
      .output(ReconcilerStatusSchema)
      .errors({ UNAUTHORIZED, CONNECTION_ERROR }),

    fleet: oc
      .route({
        method: "GET",
        path: "/hosting/fleet",
        summary: "The fleet upgrade view",
        description:
          "Per managed stage the caller can see: the serving image and pointer generation vs the namespace's newest published pointer, the release the stage is on, the platform's current release and its UpgradeClass for this child (derived from the manifests' shared-dep ranges — never stored), and the stage's state: clean / converging / lagging / rebuild-required / failed / waiting-on-ring — decoded from the reconciler's own convergence state, not a parallel enum (ADR 0074's one-verdict-one-wire). Server-side derived; the UI does no cross-endpoint joins.",
        tags: ["Hosting"],
      })
      .output(FleetViewSchema)
      .errors({ UNAUTHORIZED, CONNECTION_ERROR }),
    builds: oc.router({
      enqueue: oc
        .route({
          method: "POST",
          path: "/hosting/builds",
          summary: "Enqueue a managed build",
          description:
            "Build a namespace's bundle-set from a content-addressed source ref against a release pin (ADR 0079's build plane, ticket 08). Idempotent: a repeat enqueue of the same (source, release) returns the existing job. Execution rides the orchestrator's lease loop — until a builder binds behind the seam (tickets 09/11), jobs dead-letter with NotBuilt. The route is one of the composed router's MCP tools.",
          tags: ["Hosting", "Builds"],
        })
        .input(
          z.object({
            source: z.string().min(1).describe("Content-addressed source ref"),
            release: z
              .string()
              .min(1)
              .describe("Release pin (the framework release to build against)"),
            account: z.string().min(1).describe("Runtime account owning the build (BOS_ACCOUNT)"),
            gateway: z.string().min(1).describe("Runtime gateway owning the build (BOS_GATEWAY)"),
          }),
        )
        .output(BuildJobSchema)
        .errors({ UNAUTHORIZED, FORBIDDEN, BAD_REQUEST, NOT_FOUND, CONNECTION_ERROR }),

      get: oc
        .route({
          method: "GET",
          path: "/hosting/builds/{id}",
          summary: "Read a build job",
          description:
            "One build job's state-machine verdict — the job's current state, result ref, and error. The state machine: queued → running → succeeded | dead-letter.",
          tags: ["Hosting", "Builds"],
        })
        .input(z.object({ id: z.string().uuid() }))
        .output(BuildJobSchema)
        .errors({ UNAUTHORIZED, NOT_FOUND, CONNECTION_ERROR }),

      list: oc
        .route({
          method: "GET",
          path: "/hosting/builds",
          summary: "List a namespace's build jobs",
          description:
            "The namespace's build jobs, newest first — the fleet console's build inventory.",
          tags: ["Hosting", "Builds"],
        })
        .input(
          z.object({
            account: z.string().min(1).describe("Runtime account"),
            gateway: z.string().min(1).describe("Runtime gateway"),
          }),
        )
        .output(z.object({ builds: z.array(BuildJobSchema) }))
        .errors({ UNAUTHORIZED, CONNECTION_ERROR }),

      events: oc
        .route({
          method: "GET",
          path: "/hosting/builds/{id}/events",
          summary: "Stream a build's events (SSE)",
          description:
            "Server-sent events for one build job (ADR 0079 ticket 13): a typed event union — enqueued / leased / log-chunk / result / failed — derived from job state, never a parallel event store. Each frame carries a cursor id; reconnecting with it resumes without gaps (a missed event is recoverable because events derive from state — polling builds.get works too, the stream is never required). The stream closes when the job reaches its terminal event. Live log-chunk events flow once a builder streams them (tickets 09/11).",
          tags: ["Hosting", "Builds"],
        })
        .input(
          z.object({
            id: z.string().uuid().describe("The build job's id"),
            cursor: z
              .string()
              .optional()
              .describe("Resume from this event cursor (the last frame's id)"),
          }),
        )
        .output(asyncIteratorObject(BuildEventFrameSchema))
        .errors({ UNAUTHORIZED, NOT_FOUND, CONNECTION_ERROR }),
    }),

    source: oc.router({
      put: oc
        .route({
          method: "POST",
          path: "/hosting/sources",
          summary: "Put a source snapshot",
          description:
            "Store the authored surface as a content-addressed snapshot (ADR 0079 ticket 10): per-file sha256 digests plus the authored config, in a versioned manifest. Append-only and idempotent — identical content derives the identical ContentRef and comes back unchanged. This is the build plane's input: builds.enqueue takes the returned ref.",
          tags: ["Hosting", "Sources"],
        })
        .input(
          z.object({
            account: z.string().min(1).describe("Runtime account owning the snapshot"),
            gateway: z.string().min(1).describe("Runtime gateway owning the snapshot"),
            config: z.string().describe("The authored config's bytes (bos.app.ts)"),
            files: z
              .array(
                z.object({
                  path: z.string().min(1).describe("Relative posix path"),
                  contentBase64: z.string().describe("File bytes, base64-encoded"),
                }),
              )
              .describe("The snapshot's files"),
          }),
        )
        .output(
          z.object({
            ref: z
              .string()
              .regex(/^sha256:[a-f0-9]{64}$/)
              .describe("The snapshot's ContentRef"),
            unchanged: z.boolean().describe("True when the snapshot already existed"),
            fileCount: z.number().int(),
            totalBytes: z.number().int(),
            integrity: z.record(z.string(), z.string()).describe("path → sha256 hex digest"),
          }),
        )
        .errors({ UNAUTHORIZED, FORBIDDEN, BAD_REQUEST, CONNECTION_ERROR }),

      get: oc
        .route({
          method: "GET",
          path: "/hosting/sources/{ref}",
          summary: "Get a verified source snapshot",
          description:
            "Read a snapshot by ContentRef with verification (ADR 0046's Verified discipline): the manifest is re-digested against the ref and every file against its entry before returning — tampered bytes fail loud, never flow into a build. A foreign namespace's snapshot reads as not-found.",
          tags: ["Hosting", "Sources"],
        })
        .input(
          z.object({
            ref: z.string().regex(/^sha256:[a-f0-9]{64}$/),
            account: z.string().min(1).describe("Runtime account"),
            gateway: z.string().min(1).describe("Runtime gateway"),
          }),
        )
        .output(
          z.object({
            ref: z.string(),
            manifest: z.object({
              schemaVersion: z.number().int(),
              account: z.string(),
              gateway: z.string(),
              config: z.string(),
              files: z.array(z.object({ path: z.string(), digest: z.string() })),
            }),
            files: z.array(
              z.object({
                path: z.string(),
                digest: z.string(),
                contentBase64: z.string(),
              }),
            ),
          }),
        )
        .errors({ UNAUTHORIZED, FORBIDDEN, NOT_FOUND, CONNECTION_ERROR }),

      list: oc
        .route({
          method: "GET",
          path: "/hosting/sources",
          summary: "List a namespace's source snapshots",
          description:
            "The namespace's snapshot history, newest first — puts are append-only, so namespaces keep history for free.",
          tags: ["Hosting", "Sources"],
        })
        .input(
          z.object({
            account: z.string().min(1).describe("Runtime account"),
            gateway: z.string().min(1).describe("Runtime gateway"),
          }),
        )
        .output(
          z.object({
            snapshots: z.array(
              z.object({
                ref: z.string(),
                fileCount: z.number().int(),
                totalBytes: z.number().int(),
                createdAt: z.string(),
              }),
            ),
          }),
        )
        .errors({ UNAUTHORIZED, CONNECTION_ERROR }),
    }),

    rehearsals: oc.router({
      start: oc
        .route({
          method: "POST",
          path: "/hosting/rehearsals",
          summary: "Start the release rehearsal",
          description:
            "The release train's rehearsal leg (ADR 0079 ticket 12): enqueue rebuilds for managed children — canaries first — against the candidate release pin, before the fleet moves. Speaks BuildOrchestrator only. Fleet-eligibility is the pure gate's verdict over (upgrade class, live build states) — read it with hosting.rehearsals.get; the gate verifies again at convergence.",
          tags: ["Hosting", "Rehearsals"],
        })
        .input(
          z.object({
            release: z.string().min(1).describe("The candidate release pin"),
            upgradeClass: z
              .enum(["converge-only", "rebuild-required"])
              .describe("The upgrade class (ticket 02's classification)"),
            children: z.array(RehearsalChildInputSchema).describe("Managed children to rebuild"),
          }),
        )
        .output(RehearsalRecordSchema)
        .errors({ UNAUTHORIZED, FORBIDDEN, CONNECTION_ERROR }),

      get: oc
        .route({
          method: "GET",
          path: "/hosting/rehearsals/{id}",
          summary: "Read a rehearsal's live verdict",
          description:
            "Per-child live build states with the gate's fleet-eligibility verdict — the release record's rehearsal section and the fleet console's flagged-children feed.",
          tags: ["Hosting", "Rehearsals"],
        })
        .input(z.object({ id: z.string().min(1) }))
        .output(RehearsalStatusSchema)
        .errors({ UNAUTHORIZED, NOT_FOUND, CONNECTION_ERROR }),
    }),

    rollback: oc
      .route({
        method: "POST",
        path: "/hosting/rollback",
        summary: "Roll back to a previous deploy snapshot",
        description:
          "Republishes the config snapshot at the given block height with the CLI's verification semantics (pinned-remote SRI checks, refuse rather than half-execute), stamping rolledBackFrom; the config and the deploy record ride one atomic write signed by this runtime's own key. Own namespace only — other namespaces roll back from their own runtime's console. Refused outcomes are results (status: refused), not errors.",
        tags: ["Hosting"],
      })
      .input(
        z.object({
          account: z.string().min(1).describe("Runtime account (must be this runtime's own)"),
          gateway: z.string().min(1).describe("Runtime gateway (must be this runtime's own)"),
          blockHeight: z.number().int().min(1).describe("Block height of the target deploy row"),
        }),
      )
      .output(
        z.object({
          status: z.enum(["published", "refused"]),
          txHash: z.string().optional(),
          blockHeight: z.number().int().optional(),
          reason: z.string().optional(),
          verification: z
            .array(
              z.object({
                remote: z.string(),
                ok: z.boolean(),
                reason: z.string().optional(),
              }),
            )
            .optional(),
        }),
      )
      .errors({ UNAUTHORIZED }),
  }),

  tenants: oc.router({
    bindings: oc
      .route({
        method: "GET",
        path: "/tenants/bindings",
        summary: "Tenant bindings",
        description:
          "The framework-owned binding contract (#1046): the array the host's BindingResolver consumes per request. Self-gated — when BOS_TENANTS_TOKEN is set, the fetch must carry it as x-bos-tenants-token; unset serves (local dev posture, #665's resolution).",
        tags: ["Tenants"],
      })
      .output(z.array(NodeBindingSchema))
      .errors({ UNAUTHORIZED, CONNECTION_ERROR }),
  }),

  nodes: oc.router({
    create: oc
      .route({
        method: "POST",
        path: "/nodes",
        summary: "Create a node binding",
        description:
          "One binding row plus a published config is a node (#1046). Omit hostname to auto-assign: the account's first label under the zone (efiz.near under everything.dev → efiz.everything.dev). A custom hostname maps a domain you control to the same stage — a hostname outside this runtime's zone starts pending until its ownership is proven (a TXT record at _bos-verify.<hostname> carrying the returned token). Spawn authorization (organization role) rides on this route's gate; namespace ownership hardening is #1120's surface.",
        tags: ["Tenants"],
      })
      .input(
        z.object({
          hostname: z
            .string()
            .min(1)
            .optional()
            .describe("Node hostname — omitted derives <account-first-label>.<zone>"),
          zone: z.string().min(1).describe("The parent zone hostname"),
          tenantAccountId: z.string().min(1).describe("The node's runtime account"),
          gateway: z.string().min(1).describe("The node's config gateway"),
          parentId: z.string().uuid().optional().describe("Nearest bound ancestor node id"),
          tenancy: z.enum(["shared", "dedicated"]).default("shared"),
          status: z.enum(["active", "pending", "suspended", "pending_deletion"]).default("active"),
          hostingApp: z.string().optional(),
          hostingUrl: z.string().optional(),
          allowUiOverrides: z.boolean().default(true),
          allowBackendOverrides: z.boolean().default(false),
          allowSsr: z.boolean().default(false),
        }),
      )
      .output(NodeBindingSchema)
      .errors({ UNAUTHORIZED, FORBIDDEN, BAD_REQUEST, CONNECTION_ERROR }),

    verify: oc
      .route({
        method: "POST",
        path: "/nodes/verify",
        summary: "Verify a pending BYO domain",
        description:
          "Resolves _bos-verify.<hostname> TXT and compares it to the pending row's token; a match flips the binding active (and the stage deploy under it becomes possible).",
        tags: ["Tenants"],
      })
      .input(z.object({ hostname: z.string().min(1) }))
      .output(
        z.object({
          status: z.enum(["verified", "pending", "not-found", "error"]),
          hostname: z.string(),
          message: z.string().optional(),
        }),
      )
      .errors({ UNAUTHORIZED, BAD_REQUEST, CONNECTION_ERROR }),

    list: oc
      .route({
        method: "GET",
        path: "/nodes",
        summary: "List node bindings",
        description:
          "The zone's (or tenant's) node rows — the domain inventory the console renders.",
        tags: ["Tenants"],
      })
      .input(
        z.object({
          zone: z.string().optional(),
          tenantAccountId: z.string().optional(),
        }),
      )
      .output(z.object({ nodes: z.array(NodeBindingSchema) }))
      .errors({ UNAUTHORIZED, CONNECTION_ERROR }),

    remove: oc
      .route({
        method: "POST",
        path: "/nodes/remove",
        summary: "Remove a node binding",
        tags: ["Tenants"],
      })
      .input(z.object({ hostname: z.string().min(1) }))
      .output(z.object({ removed: z.boolean() }))
      .errors({ UNAUTHORIZED, FORBIDDEN, BAD_REQUEST, CONNECTION_ERROR }),
  }),

  secrets: oc.router({
    set: oc
      .route({
        method: "POST",
        path: "/secrets/set",
        summary: "Store a runtime secret",
        description:
          "Seals the value with the runtime's KEK (derived from the platform root secret) and stores it keyed by (account, gateway, name). Values are never echoed back after set.",
        tags: ["Secrets"],
      })
      .input(
        z.object({
          account: z.string().min(1).describe("Runtime account (NEAR account id)"),
          gateway: z.string().min(1).describe("Runtime gateway id (its public domain)"),
          name: z
            .string()
            .regex(/^[A-Z][A-Z0-9_]*$/)
            .describe("Secret name, UPPER_SNAKE_CASE — BOS_* and PORT are reserved"),
          value: z.string().min(1).describe("The secret value (plaintext in transit over TLS)"),
        }),
      )
      .output(
        z.object({
          name: z.string(),
        }),
      )
      .errors({ UNAUTHORIZED, BAD_REQUEST, CONNECTION_ERROR }),

    list: oc
      .route({
        method: "POST",
        path: "/secrets/list",
        summary: "List runtime secret status",
        description:
          "Names + set/missing/undeclared status only — never values. `declared` reconciles the stored rows against the runtime's declared secrets.",
        tags: ["Secrets"],
      })
      .input(
        z.object({
          account: z.string().min(1),
          gateway: z.string().min(1),
          declared: z.array(z.string()).optional(),
        }),
      )
      .output(
        z.object({
          secrets: z.array(
            z.object({
              name: z.string(),
              state: z.enum(["set", "missing", "undeclared"]),
            }),
          ),
          missing: z.array(z.string()),
        }),
      )
      .errors({ UNAUTHORIZED, CONNECTION_ERROR }),

    rotate: oc
      .route({
        method: "POST",
        path: "/secrets/rotate",
        summary: "Re-seal the vault under the current root secret",
        description:
          "The KEK rotation job (ADR 0061): every row is opened under the caller-supplied previous root secret and re-sealed under this runtime's current one. Idempotent — rows already under the current KEK are skipped. The previous secret is the proof; a wrong one opens nothing and rotates nothing.",
        tags: ["Secrets"],
      })
      .input(z.object({ previousSecret: z.string().min(1) }))
      .output(
        z.object({
          rotated: z.number().int(),
          failed: z.number().int(),
        }),
      )
      .errors({ UNAUTHORIZED, CONNECTION_ERROR }),

    remove: oc
      .route({
        method: "POST",
        path: "/secrets/remove",
        summary: "Remove a runtime secret",
        tags: ["Secrets"],
      })
      .input(
        z.object({
          account: z.string().min(1),
          gateway: z.string().min(1),
          name: z.string().min(1),
        }),
      )
      .output(z.object({ removed: z.boolean() }))
      .errors({ UNAUTHORIZED, CONNECTION_ERROR }),
  }),
});

export type ContractType = typeof contract;
