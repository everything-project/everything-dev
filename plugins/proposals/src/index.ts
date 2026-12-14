import { MemoryPublisher } from "@orpc/publisher/memory";
import { type Implementer, implement, ORPCError } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { Context, Effect, Layer } from "effect";
import { Plugin } from "every-plugin";
import { z } from "zod";
import { contract, type ProposalEventSchema } from "./contract";
import { DatabaseTag, database } from "./db/database";
import type { AuthPluginContext as AuthContext } from "./lib/auth-types.gen";
import { ProposalService, ProposalServiceLive } from "./services/proposals";

type ProposalEvent = z.infer<typeof ProposalEventSchema>;

type ProposalEvents = {
  proposal: ProposalEvent;
};

type ProposalContext = AuthContext & {
  allowPrivateSubmission?: boolean;
  resubmissionPolicy?: "rejected-only" | "rejected-or-removed";
};

const ProposalContextSchema = z.custom<ProposalContext>();

const builder: Implementer<typeof contract, ProposalContext & WithEffectContext<any>> = implement(
  contract,
).$context<ProposalContext & WithEffectContext<any>>();

export default Plugin(
  "proposals",
  {
    variables: z.object({
      privatePluginIds: z.array(z.string().min(1).max(100)).default([]),
    }),
    secrets: z.object({
      PROPOSALS_DATABASE_URL: z.string().default("pglite:.bos/db/proposals"),
    }),
    context: ProposalContextSchema,
    contract,
    database,
  },
  (config) =>
    Effect.gen(function* () {
      const proposals = Context.get(
        yield* Layer.build(
          ProposalServiceLive.pipe(
            Layer.provide(Layer.succeed(DatabaseTag, yield* database.Database)),
          ),
        ),
        ProposalService,
      );
      const publisher = new MemoryPublisher<ProposalEvents>({
        resume: { enabled: true, ttl: 120 * 1000 },
      });
      const privatePluginIds = new Set(config.variables.privatePluginIds);

      yield* Effect.log("[Proposals] Services Initialized");

      const requireAuth = builder.middleware(async ({ context, next }) => {
        if (!context.user || !context.userId) {
          throw new ORPCError("UNAUTHORIZED", { message: "Authentication required" });
        }
        return next({ context });
      });

      const requireAdmin = builder.middleware(async ({ context, next }) => {
        if (!context.user || !context.userId) {
          throw new ORPCError("UNAUTHORIZED", { message: "Authentication required" });
        }
        if (context.user.role !== "admin") {
          throw new ORPCError("FORBIDDEN", { message: "Admin access required" });
        }
        return next({ context });
      });

      const requireAuthOrApiKey = builder.middleware(async ({ context, next }) => {
        if (!context.user && !context.userId && !context.apiKey) {
          throw new ORPCError("UNAUTHORIZED", {
            message: "Authentication required",
            data: { hint: "Sign in or provide an API key" },
          });
        }
        return next({ context });
      });

      const viewerId = (context: ProposalContext) =>
        context.near?.primaryAccountId ?? context.userId ?? context.apiKey?.id;

      const proposalScope = (context: ProposalContext) => ({
        privatePluginIds: Array.from(privatePluginIds),
        viewerId: viewerId(context),
        isAdmin: context.user?.role === "admin",
      });

      const canReadProposal = (context: ProposalContext, pluginId: string, entityId: string) =>
        Effect.gen(function* () {
          if (!privatePluginIds.has(pluginId) || context.user?.role === "admin") return true;
          const scoped = yield* proposals.getProposals({
            pluginId,
            entityId,
            limit: 1,
            ...proposalScope(context),
          });
          return scoped.data.length > 0;
        });

      const publishProposalEvent = (action: string, proposal: any) =>
        Effect.promise(() =>
          publisher.publish("proposal", {
            action,
            pluginId: proposal.pluginId,
            entityId: proposal.entityId,
            reviewStatus: proposal.reviewStatus,
            applyStatus: proposal.applyStatus,
            removeStatus: proposal.removeStatus,
            submissionCount: proposal.submissionCount,
            timestamp: new Date().toISOString(),
          }),
        );

      return {
        rpc: {
          propose: builder.propose.use(requireAuthOrApiKey).effect(function* ({ input, context }) {
            if (privatePluginIds.has(input.pluginId) && !context.allowPrivateSubmission) {
              return yield* Effect.fail(
                new ORPCError("BAD_REQUEST", {
                  message: "Use the plugin's dedicated proposal endpoint",
                }),
              );
            }
            const actorId =
              context.near?.primaryAccountId ?? context.userId ?? context.apiKey?.id ?? "unknown";
            const result = yield* proposals.propose({
              ...input,
              actorId,
              actor: context.user ?? undefined,
              resubmissionPolicy: context.resubmissionPolicy,
            });
            yield* publishProposalEvent("proposed", result);
            return { data: result };
          }),

          approve: builder.approve.use(requireAdmin).effect(function* ({ input, context }) {
            const result = yield* proposals.approve({
              ...input,
              actorId: context.userId!,
              actor: context.user ?? undefined,
            });
            yield* publishProposalEvent("approved", result);
            return { data: result };
          }),

          reject: builder.reject.use(requireAdmin).effect(function* ({ input, context }) {
            const result = yield* proposals.reject({
              ...input,
              actorId: context.userId!,
              actor: context.user ?? undefined,
            });
            yield* publishProposalEvent("rejected", result);
            return { data: result };
          }),

          reopen: builder.reopen.use(requireAdmin).effect(function* ({ input, context }) {
            const result = yield* proposals.reopen({
              ...input,
              actorId: context.userId!,
              actor: context.user ?? undefined,
            });
            yield* publishProposalEvent("reopened", result);
            return { data: result };
          }),

          remove: builder.remove.use(requireAdmin).effect(function* ({ input, context }) {
            const result = yield* proposals.remove({
              ...input,
              actorId: context.userId!,
              actor: context.user ?? undefined,
            });
            yield* publishProposalEvent("removed", result);
            return { data: result };
          }),

          markApplied: builder.markApplied.use(requireAdmin).effect(function* ({ input }) {
            const result = yield* proposals.markApplied(input);
            yield* publishProposalEvent("applied", result);
            return { data: result };
          }),

          markApplyFailed: builder.markApplyFailed.use(requireAdmin).effect(function* ({ input }) {
            const result = yield* proposals.markApplyFailed(input);
            yield* publishProposalEvent("apply_failed", result);
            return { data: result };
          }),

          markRemoved: builder.markRemoved.use(requireAdmin).effect(function* ({ input }) {
            const result = yield* proposals.markRemoved(input);
            yield* publishProposalEvent("removed", result);
            return { data: result };
          }),

          markRemoveFailed: builder.markRemoveFailed.use(requireAdmin).effect(function* ({
            input,
          }) {
            const result = yield* proposals.markRemoveFailed(input);
            yield* publishProposalEvent("remove_failed", result);
            return { data: result };
          }),

          getProposals: builder.getProposals.effect(function* ({ input, context }) {
            const isAdmin = context.user?.role === "admin";
            const result = yield* proposals.getProposals({
              ...input,
              ...proposalScope(context),
            });
            if (isAdmin) return result;
            return {
              data: result.data.map(
                (entry: { createdBy: string; payload: unknown; [key: string]: unknown }) => {
                  const { createdBy: _createdBy, payload: _payload, ...proposal } = entry;
                  return { ...proposal, payload: null, createdBy: "[hidden]" as const };
                },
              ),
              meta: result.meta,
            };
          }),

          getProposalCount: builder.getProposalCount.effect(function* ({ input, context }) {
            if (!(yield* canReadProposal(context, input.pluginId, input.entityId))) {
              return { ...input, totalCount: 0 };
            }
            return yield* proposals.getProposalCount(input);
          }),

          getAuditLog: builder.getAuditLog.use(requireAdmin).effect(function* ({ input, context }) {
            if (!(yield* canReadProposal(context, input.pluginId, input.entityId))) {
              return {
                data: [],
                meta: { total: 0, hasMore: false, nextCursor: null },
              };
            }
            return yield* proposals.getAuditLog(input);
          }),

          getSubmissions: builder.getSubmissions.use(requireAdmin).effect(function* ({ input }) {
            return yield* proposals.getSubmissions(input);
          }),

          getMySubmission: builder.getMySubmission.use(requireAuth).effect(function* ({
            input,
            context,
          }) {
            const nearAccounts = [
              context.near?.primaryAccountId,
              ...(context.near?.linkedAccounts ?? []).map(({ accountId }) => accountId),
            ];
            const submittedBy = Array.from(
              new Set(
                [
                  context.userId,
                  ...nearAccounts,
                  ...nearAccounts.map((accountId) => accountId?.toLowerCase()),
                ].filter((value): value is string => Boolean(value)),
              ),
            );
            return yield* proposals.getMySubmission({
              ...input,
              submittedBy,
            });
          }),

          getReviewHistory: builder.getReviewHistory.use(requireAdmin).effect(function* ({
            input,
          }) {
            return yield* proposals.getReviewHistory(input);
          }),

          subscribe: builder.subscribe.handler(async function* ({
            input,
            context,
            signal,
            lastEventId,
          }) {
            const iterator = publisher.subscribe("proposal", { signal, lastEventId });
            for await (const event of iterator) {
              if (input.pluginId && event.pluginId !== input.pluginId) continue;
              if (input.entityId && event.entityId !== input.entityId) continue;
              if (
                !(await Effect.runPromise(canReadProposal(context, event.pluginId, event.entityId)))
              ) {
                continue;
              }
              yield event;
            }
          }),
        },
      };
    }),
);
