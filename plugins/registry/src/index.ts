import { ORPCError } from "@orpc/server";
import { Context, Effect, Layer } from "effect";
import { createPlugin } from "every-plugin";
import { RegistryClient } from "everything-dev/registry";
import { z } from "zod";
import { contract } from "./contract";
import type { AuthPluginContext as AuthContext } from "./lib/auth-types.gen";
import { ContextSchema } from "./lib/context";
import type { PluginsClient } from "./lib/plugins-client.gen";
import {
  bindRegistryClient,
  DEFAULT_REGISTRY_NAMESPACE,
  RegistryConfigService,
} from "./services/config";
import { ModuleCatalog } from "./services/module-catalog";
import { ModuleCatalogDemoLive } from "./services/module-catalog-demo";
import {
  type RegistryRelayForwarder,
  RegistryRelayRefused,
  RegistryService,
} from "./services/registry";

const RELAY_REFUSAL_CODE = {
  forbidden: "FORBIDDEN",
  bad_request: "BAD_REQUEST",
  unauthorized: "UNAUTHORIZED",
  unavailable: "SERVICE_UNAVAILABLE",
} as const satisfies Record<RegistryRelayRefused["status"], string>;

export function relayRefusalToContractError(
  refusal: RegistryRelayRefused,
): ORPCError<string, unknown> {
  return new ORPCError(RELAY_REFUSAL_CODE[refusal.status], {
    message: refusal.message,
    data: { action: "relay" },
    cause: refusal,
  });
}

function headersToRecord(
  reqHeaders: Headers | Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!reqHeaders) return undefined;
  return reqHeaders instanceof Headers ? Object.fromEntries(reqHeaders.entries()) : reqHeaders;
}

function authRelayForwarder(plugins: Partial<PluginsClient>): RegistryRelayForwarder | undefined {
  const auth = plugins.auth;
  if (!auth) return undefined;
  return async ({ payload, reqHeaders }) => {
    const client = auth.client({ reqHeaders: headersToRecord(reqHeaders) });
    const result = await client.nearRelay({ payload });
    return { txHash: result.txHash, relayerAccountId: result.relayerAccountId ?? null };
  };
}

export default createPlugin.withPlugins<PluginsClient>()({
  variables: z.object({
    registryNamespace: z.string().optional(),
  }),

  secrets: z.object({}),

  context: ContextSchema,

  contract,

  servicesTag: RegistryClient,

  initialize: (config, plugins) =>
    Effect.gen(function* () {
      const registryConfig = RegistryConfigService.Live({
        namespace: config.variables.registryNamespace,
      });

      yield* Effect.logInfo("[Registry] Services Initialized");
      return Layer.mergeAll(
        RegistryService.Live(authRelayForwarder(plugins)).pipe(Layer.provide(registryConfig)),
        Layer.succeed(
          RegistryClient,
          bindRegistryClient(config.variables.registryNamespace ?? DEFAULT_REGISTRY_NAMESPACE),
        ),
        ModuleCatalogDemoLive,
      );
    }),

  createRouter: (builder) => {
    const requireNearAccount = builder.middleware(async ({ context, next }) => {
      if (!context.near?.primaryAccountId) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "NEAR wallet required",
          data: {
            authType: "near",
            hint: "Link a NEAR wallet to perform this action",
          },
        });
      }

      return next({
        context: {
          nearAccountId: context.near?.primaryAccountId,
          reqHeaders: context.reqHeaders,
        } as AuthContext,
      });
    });

    return {
      listRegistryApps: builder.listRegistryApps.handler(async ({ input, context }) => {
        const registryService = Context.get(context["effect/context"], RegistryService);
        return await registryService.listRegistryApps(input);
      }),

      getRegistryAppsByAccount: builder.getRegistryAppsByAccount.handler(
        async ({ input, context }) => {
          const registryService = Context.get(context["effect/context"], RegistryService);
          return await registryService.getRegistryAppsByAccount(input.accountId);
        },
      ),

      getRegistryApp: builder.getRegistryApp.handler(async ({ input, context, errors }) => {
        const registryService = Context.get(context["effect/context"], RegistryService);
        const result = await registryService.getRegistryApp(input.accountId, input.gatewayId);
        if (!result) {
          throw errors.NOT_FOUND({
            message: "Published app not found",
            data: {
              resource: "published-app",
              resourceId: `${input.accountId}/${input.gatewayId}`,
            },
          });
        }

        return { data: result };
      }),

      getRegistryAppByHost: builder.getRegistryAppByHost.handler(
        async ({ input, context, errors }) => {
          const registryService = Context.get(context["effect/context"], RegistryService);
          const result = await registryService.getRegistryAppByHost(input.hostUrl);
          if (!result) {
            throw errors.NOT_FOUND({
              message: "Published app not found for host",
              data: {
                resource: "published-app-host",
                resourceId: input.hostUrl,
              },
            });
          }

          return { data: result };
        },
      ),

      getRegistryStatus: builder.getRegistryStatus.handler(async ({ context }) => {
        const registryService = Context.get(context["effect/context"], RegistryService);
        return registryService.getRegistryStatus();
      }),

      getManifest: builder.getManifest.handler(async ({ input, context, errors }) => {
        const registryService = Context.get(context["effect/context"], RegistryService);
        try {
          return await registryService.getManifest(input);
        } catch (error) {
          throw errors.BAD_REQUEST({
            message: error instanceof Error ? error.message : "Invalid runtime ref",
            data: {},
          });
        }
      }),

      resolveRuntime: builder.resolveRuntime.handler(async ({ input, context, errors }) => {
        const registryService = Context.get(context["effect/context"], RegistryService);
        try {
          return await registryService.resolveRuntime(input);
        } catch (error) {
          throw errors.BAD_REQUEST({
            message: error instanceof Error ? error.message : "Resolution failed",
            data: {},
          });
        }
      }),

      prepareRegistryMetadataWrite: builder.prepareRegistryMetadataWrite.handler(
        async ({ input, context }) => {
          const registryService = Context.get(context["effect/context"], RegistryService);
          return {
            data: registryService.prepareRegistryMetadataWrite(input),
          };
        },
      ),

      prepareRegistryConfigWrite: builder.prepareRegistryConfigWrite.handler(
        async ({ input, context }) => {
          const registryService = Context.get(context["effect/context"], RegistryService);
          return { data: registryService.prepareRegistryConfigWrite(input) };
        },
      ),

      relayRegistryMetadataWrite: builder.relayRegistryMetadataWrite
        .use(requireNearAccount)
        .handler(async ({ input, context, errors }) => {
          const registryService = Context.get(context["effect/context"], RegistryService);
          try {
            const senderId = registryService.getRegistryRelaySender(input.payload);

            if (context.near?.primaryAccountId && senderId !== context.near?.primaryAccountId) {
              throw errors.FORBIDDEN({
                message: "Signed delegate payload does not match your linked NEAR account",
                data: { action: "relay" },
              });
            }

            const result = await registryService.relayRegistryMetadataWrite(
              input.payload,
              context.reqHeaders,
            );

            return { data: result };
          } catch (error) {
            if (error instanceof RegistryRelayRefused) {
              throw relayRefusalToContractError(error);
            }
            if (error instanceof ORPCError) {
              throw error;
            }

            throw errors.BAD_REQUEST({
              message: error instanceof Error ? error.message : "Failed to relay metadata write",
              data: {},
              cause: error,
            });
          }
        }),

      kvGet: builder.kvGet.handler(async ({ input, context, errors }) => {
        const registryService = Context.get(context["effect/context"], RegistryService);
        const value = await registryService.kvGet(input.path);
        if (value == null) {
          throw errors.NOT_FOUND({
            message: "Key not found",
            data: { resource: "kv-key", resourceId: input.path },
          });
        }
        return { data: value };
      }),

      kvList: builder.kvList.handler(async ({ input, context }) => {
        const registryService = Context.get(context["effect/context"], RegistryService);
        return registryService.kvList(input);
      }),

      kvPrepareWrite: builder.kvPrepareWrite.handler(async ({ input, context }) => {
        const registryService = Context.get(context["effect/context"], RegistryService);
        return { data: registryService.kvPrepareWrite(input.entries) };
      }),

      kvRelayWrite: builder.kvRelayWrite
        .use(requireNearAccount)
        .handler(async ({ input, context, errors }) => {
          const registryService = Context.get(context["effect/context"], RegistryService);
          try {
            const senderId = registryService.getRegistryRelaySender(input.payload);

            if (context.near?.primaryAccountId && senderId !== context.near?.primaryAccountId) {
              throw errors.FORBIDDEN({
                message: "Signed delegate payload does not match your linked NEAR account",
                data: { action: "relay" },
              });
            }

            const result = await registryService.kvRelayWrite(input.payload, context.reqHeaders);

            return { data: result };
          } catch (error) {
            if (error instanceof RegistryRelayRefused) {
              throw relayRefusalToContractError(error);
            }
            if (error instanceof ORPCError) {
              throw error;
            }

            throw errors.BAD_REQUEST({
              message: error instanceof Error ? error.message : "Failed to relay KV write",
              data: {},
              cause: error,
            });
          }
        }),

      listModules: builder.listModules.effect(function* ({ input, context }) {
        const catalog = Context.get(context["effect/context"], ModuleCatalog);
        const modules = yield* catalog.list;
        const q = input.q?.toLowerCase();
        const filtered = q
          ? modules.filter(
              (moduleSummary) =>
                moduleSummary.name.includes(q) ||
                moduleSummary.publisher.includes(q) ||
                moduleSummary.provides.some((tagId) => tagId.toLowerCase().includes(q)),
            )
          : modules;
        return { data: [...filtered] };
      }),

      getModule: builder.getModule.effect(function* ({ input, context, errors }) {
        const catalog = Context.get(context["effect/context"], ModuleCatalog);
        const result = yield* catalog.detail(input.publisher, input.name).pipe(
          Effect.catchTag("ModuleNotFound", () =>
            Effect.fail(
              errors.NOT_FOUND({
                message: `No module ${input.publisher}/${input.name}`,
                data: {
                  resource: "registry-module",
                  resourceId: `${input.publisher}/${input.name}`,
                },
              }),
            ),
          ),
        );
        return { data: result };
      }),
    };
  },
});
