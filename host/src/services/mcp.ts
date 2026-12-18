import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { SmartCoercionHandlerPlugin, StandardJsonSchemaConverter } from "@orpc/json-schema";
import { McpRegistrar } from "@orpc/mcp";
import { ZodToJsonSchemaConverter } from "@orpc/zod";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AuthPluginContext, HonoEnv } from "../lib/auth";
import { logger } from "../utils/logger";
import { buildPluginContext } from "./auth";
import type { RuntimeConfig } from "./config";
import { buildCatalog, type CatalogEntry, searchCatalog } from "./mcp-catalog";

export const CATALOG_TOOL_NAME = "catalog_search";

export function isMcpRequestAuthorized(context: AuthPluginContext): boolean {
  return context.isAuthenticated === true;
}

const mcpAuthContexts = new WeakMap<Request, AuthPluginContext>();

let mcpHandlerClose: (() => Promise<void>) | null = null;

let mcpDescriptorConfig: RuntimeConfig | null = null;

let mcpCatalogStats: { tools: number; approxListTokens: number } | null = null;

const mcpCatalogs = new WeakMap<object, CatalogEntry[]>();

const catalogForRouter = (
  router: unknown,
  tools: Record<string, CatalogEntrySource>,
): CatalogEntry[] => {
  const key = router as object;
  const cached = mcpCatalogs.get(key);
  if (cached) return cached;
  const catalog = buildCatalog(tools);
  mcpCatalogs.set(key, catalog);
  mcpCatalogStats = {
    tools: catalog.length,
    approxListTokens: catalog.reduce((sum, entry) => sum + entry.tokens, 0),
  };
  return catalog;
};

interface CatalogEntrySource {
  description?: string;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean } | undefined;
}

function registerCatalogSearchTool(server: McpServer, catalog: CatalogEntry[]) {
  server.registerTool(
    CATALOG_TOOL_NAME,
    {
      title: "Search the tool catalog",
      description:
        "Search every tool on this server by name and description, with per-tool token-size estimates. Call this before tools/list to find tools or budget context — results carry names and sizes, not schemas. Execute a returned name with tools/call. Omit query to page the whole catalog.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe(
            "Words to rank tools by — name segments rank first, then descriptions. Omit to list everything.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Page size (default 20, max 100)."),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Page offset — pass next from the previous result."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit, offset }) => {
      const result = searchCatalog(catalog, { query, limit, offset });
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    },
  );
}

export function buildMcpDescriptor(origin: string): Record<string, unknown> | null {
  const config = mcpDescriptorConfig;
  if (!config) return null;
  return {
    name: `${config.title ?? config.account} MCP`,
    endpoint: `${origin}/api/mcp`,
    transport: "streamable-http",
    auth: {
      type: "api-key",
      header: "x-api-key",
      login: "bos login",
      description:
        "Pass an API key via the x-api-key header. Create one at /settings/api-keys after signing in with your NEAR wallet, or run `bos login` to mint one from a machine with a browser.",
    },
    docs: `${origin}/api`,
    spec: `${origin}/api/spec.json`,
    agentCard: `${origin}/.well-known/agent-card.json`,
    ...(mcpCatalogStats
      ? {
          catalog: {
            searchTool: CATALOG_TOOL_NAME,
            tools: mcpCatalogStats.tools,
            approxListTokens: mcpCatalogStats.approxListTokens,
            note: "tools/list size estimate in tokens (4 chars/token). Use the searchTool to find tools by name without listing the full catalog. Tool names are disclosed only to authenticated callers.",
          },
        }
      : {}),
  };
}

/**
 * The A2A discovery card (#1658) — the well-known file agent harnesses
 * auto-discover. Same config gate and catalog posture as the MCP descriptor;
 * the card points AT the descriptor rather than restating it.
 */
export function buildAgentCard(origin: string): Record<string, unknown> | null {
  const config = mcpDescriptorConfig;
  if (!config) return null;
  return {
    name: config.title ?? config.account,
    origin,
    url: `${origin}/api/mcp`,
    transport: "streamable-http",
    authentication: {
      type: "api-key",
      header: "x-api-key",
      login: "bos login",
    },
    links: {
      skills: `${origin}/skill.md`,
      llms: `${origin}/llms.txt`,
      docs: `${origin}/api`,
      spec: `${origin}/api/spec.json`,
      descriptor: `${origin}/.well-known/mcp.json`,
    },
    ...(mcpCatalogStats
      ? {
          catalog: {
            tools: mcpCatalogStats.tools,
            approxListTokens: mcpCatalogStats.approxListTokens,
            posture: "tool counts are public; tool names require authentication",
          },
        }
      : {}),
  };
}

export function closeMcpServer(): Promise<void> {
  mcpDescriptorConfig = null;
  mcpCatalogStats = null;
  return mcpHandlerClose?.() ?? Promise.resolve();
}

export async function mountMcpRoute(
  app: Hono<HonoEnv>,
  options: {
    config: RuntimeConfig;
    /** Live accessors: tool calls dispatch through the serving generation's
     * router and effect context (#1032, #1141). */
    getApiRouter: () => unknown;
    getEffectContext: () => unknown;
  },
) {
  const { config, getApiRouter, getEffectContext } = options;

  // KEEP: one registrar per router generation — the dev adopt swaps the
  // serving router and MCP tool calls must follow it like /api/rpc (#1141).
  const registrars = new WeakMap<object, McpRegistrar<any>>();
  const registrarFor = (router: unknown): McpRegistrar<any> => {
    const cached = registrars.get(router as object);
    if (cached) return cached;
    const converters = [new StandardJsonSchemaConverter(), new ZodToJsonSchemaConverter()];
    const registrar = new McpRegistrar(router as any, {
      converters,
      plugins: [new SmartCoercionHandlerPlugin({ converters })],
    });
    registrars.set(router as object, registrar);
    return registrar;
  };

  const handler = createMcpHandler(async (mcpCtx) => {
    const server = new McpServer({
      name: `${config.title ?? config.account} MCP`,
      version: "1.0.0",
    });
    // KEEP: the SDK gives this callback no caller context — auth rides a
    // WeakMap keyed on the exact Request, and `mcpCtx.requestInfo` must be
    // that same instance passed to handler.fetch below (wire tests pin it).
    const authContext = mcpCtx.requestInfo ? mcpAuthContexts.get(mcpCtx.requestInfo) : undefined;
    if (!authContext) {
      throw new Error("Internal error: no auth context for MCP request");
    }
    const registered = await registrarFor(getApiRouter()).register(server, {
      context: { ...authContext, "effect/context": getEffectContext() },
    });
    const catalog = catalogForRouter(getApiRouter(), registered.tools);
    if (CATALOG_TOOL_NAME in registered.tools) {
      logger.warn(
        `[MCP] A procedure already claims the "${CATALOG_TOOL_NAME}" tool name; catalog search is unavailable.`,
      );
    } else {
      registerCatalogSearchTool(server, catalog);
    }
    return server;
  });
  mcpHandlerClose = () => handler.close();
  mcpDescriptorConfig = config;

  app.all("/api/mcp", async (c: Context<HonoEnv>) => {
    const context = buildPluginContext(c);

    if (!isMcpRequestAuthorized(context)) {
      logger.warn(`[MCP] Rejected unauthenticated ${c.req.method} /api/mcp`);
      return c.json(
        {
          error: "Authentication required. Pass an API key (x-api-key header) or sign in.",
        },
        401,
        { "WWW-Authenticate": 'Bearer realm="mcp"' },
      );
    }

    mcpAuthContexts.set(c.req.raw, context);

    let parsedBody: unknown;
    if (c.req.method === "POST") {
      try {
        const clone = c.req.raw.clone();
        parsedBody = await clone.json();
      } catch {
        // KEEP: invalid JSON — the MCP transport reports the parse error.
      }
    }

    return handler.fetch(c.req.raw, { parsedBody });
  });
}
