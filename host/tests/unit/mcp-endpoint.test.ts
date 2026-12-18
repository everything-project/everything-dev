import "@orpc/openapi/extensions/route";
import { os } from "@orpc/server";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { HonoEnv } from "../../src/lib/auth";

const authContext = {
  isAuthenticated: true,
  authMethod: "apiKey",
  userId: "user-1",
};

vi.mock("../../src/services/auth", () => ({
  buildPluginContext: () => authContext,
}));

const { buildAgentCard, buildMcpDescriptor, closeMcpServer, mountMcpRoute } = await import(
  "../../src/services/mcp"
);

function rpc(method: string, params?: unknown, id: number | string = 1, extraHeaders = {}) {
  return {
    method: "POST" as const,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
  };
}

const modernEnvelope = {
  _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
  },
};

async function jsonRpcBody(res: Response) {
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const text = await res.text();
    const dataLines = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    return JSON.parse(dataLines[dataLines.length - 1] ?? "{}");
  }
  return res.json();
}

describe("mountMcpRoute endpoint", () => {
  let app: Hono<HonoEnv>;
  let apiRouter: object;

  beforeEach(async () => {
    app = new Hono<HonoEnv>();
    apiRouter = {
      echo: os
        .route({ method: "POST", path: "/echo", operationId: "echo" })
        .input(z.object({ message: z.string() }))
        .handler(async ({ input }) => ({ echoed: input.message })),
      submitEvent: os
        .route({ method: "POST", path: "/events", operationId: "submitEvent" })
        .input(z.object({ name: z.string(), payload: z.json() }))
        .handler(async ({ input }) => ({ accepted: input.name, payload: input.payload })),
    };
    await mountMcpRoute(app, {
      getApiRouter: () => apiRouter,
      config: { title: "Test MCP" } as never,
      getEffectContext: () => ({}),
    });
  });

  it("advertises the descriptor once mounted", async () => {
    const descriptor = buildMcpDescriptor("https://host.example");
    expect(descriptor?.endpoint).toBe("https://host.example/api/mcp");
    expect((descriptor!.auth as { header: string }).header).toBe("x-api-key");
    expect(descriptor?.agentCard).toBe("https://host.example/.well-known/agent-card.json");
  });

  it("serves the A2A agent card pointing at the descriptor", () => {
    const card = buildAgentCard("https://host.example") as {
      name: string;
      origin: string;
      url: string;
      authentication: { header: string; login: string };
      links: Record<string, string>;
    };
    expect(card).not.toBeNull();
    expect(card.name).toBe("Test MCP");
    expect(card.origin).toBe("https://host.example");
    expect(card.url).toBe("https://host.example/api/mcp");
    expect(card.authentication).toMatchObject({ header: "x-api-key", login: "bos login" });
    expect(card.links.descriptor).toBe("https://host.example/.well-known/mcp.json");
    expect(card.links.skills).toBe("https://host.example/skill.md");
    expect(card.links.spec).toBe("https://host.example/api/spec.json");
  });

  it("lists schema-derived tools over the wire", async () => {
    const res = await app.request("/api/mcp", rpc("tools/list"));
    expect(res.status).toBe(200);
    const body = await jsonRpcBody(res);
    const tools = body.result.tools as Array<{ name: string; inputSchema: unknown }>;
    expect(tools.map((tool) => tool.name)).toContain("echo");
    const echo = tools.find((tool) => tool.name === "echo");
    expect(JSON.stringify(echo?.inputSchema)).not.toContain("#/components/");
    expect(echo?.inputSchema).toMatchObject({ type: "object", required: ["message"] });
  });

  it("executes a legacy tool call and returns structured content", async () => {
    const res = await app.request(
      "/api/mcp",
      rpc("tools/call", { name: "echo", arguments: { message: "hello" } }),
    );
    expect(res.status).toBe(200);
    const body = await jsonRpcBody(res);
    expect(body.result.isError).toBeUndefined();
    expect(body.result.structuredContent).toEqual({ echoed: "hello" });
    expect(body.result.content[0].type).toBe("text");
  });

  it("returns a model-readable tool error for invalid arguments", async () => {
    const res = await app.request("/api/mcp", rpc("tools/call", { name: "echo", arguments: {} }));
    const body = await jsonRpcBody(res);
    expect(body.result.isError).toBe(true);
    expect(JSON.parse(body.result.content[0].text).message).toBe("Input validation failed");
  });

  it("serves the same surface through the modern per-request envelope", async () => {
    const res = await app.request(
      "/api/mcp",
      rpc("tools/call", { name: "echo", arguments: { message: "hi" }, ...modernEnvelope }, 1, {
        "mcp-method": "tools/call",
        "mcp-name": "echo",
      }),
    );
    expect(res.status).toBe(200);
    const body = await jsonRpcBody(res);
    expect(body.result.structuredContent).toEqual({ echoed: "hi" });
  });

  it("registers a recursive body schema self-contained and executes it (#670)", async () => {
    const res = await app.request("/api/mcp", rpc("tools/list"));
    expect(res.status).toBe(200);
    const body = await jsonRpcBody(res);
    const tools = body.result.tools as Array<{ name: string; inputSchema: unknown }>;
    const submitEvent = tools.find((tool) => tool.name === "submitEvent");
    expect(submitEvent).toBeDefined();
    const advertised = JSON.stringify(submitEvent?.inputSchema);
    expect(advertised).not.toContain("#/components/");

    const call = await app.request(
      "/api/mcp",
      rpc("tools/call", {
        name: "submitEvent",
        arguments: { name: "a", payload: { nested: [1, { deep: null }] } },
      }),
    );
    expect(call.status).toBe(200);
    const result = await jsonRpcBody(call);
    expect(result.result.structuredContent).toEqual({
      accepted: "a",
      payload: { nested: [1, { deep: null }] },
    });
  });

  it("follows a router swap — the dev adopt's next generation serves (#1141)", async () => {
    const before = await jsonRpcBody(await app.request("/api/mcp", rpc("tools/list")));
    expect((before.result.tools as Array<{ name: string }>).map((tool) => tool.name)).toContain(
      "echo",
    );

    apiRouter = {
      ping: os
        .route({ method: "POST", path: "/ping", operationId: "ping" })
        .input(z.object({ nonce: z.string() }))
        .handler(async ({ input }) => ({ pong: input.nonce })),
    };

    const after = await jsonRpcBody(await app.request("/api/mcp", rpc("tools/list")));
    const names = (after.result.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(names).toContain("ping");
    expect(names).not.toContain("echo");

    const call = await app.request(
      "/api/mcp",
      rpc("tools/call", { name: "ping", arguments: { nonce: "n1" } }),
    );
    expect(call.status).toBe(200);
    const result = await jsonRpcBody(call);
    expect(result.result.structuredContent).toEqual({ pong: "n1" });
  });
});

describe("mcp catalog search", () => {
  let app: Hono<HonoEnv>;
  let apiRouter: object;

  beforeEach(async () => {
    app = new Hono<HonoEnv>();
    apiRouter = {
      echo: os
        .route({ method: "POST", path: "/echo", operationId: "echo" })
        .input(z.object({ message: z.string() }))
        .handler(async ({ input }) => ({ echoed: input.message })),
      submitEvent: os
        .route({ method: "POST", path: "/events", operationId: "submitEvent" })
        .input(z.object({ name: z.string(), payload: z.json() }))
        .handler(async ({ input }) => ({ accepted: input.name, payload: input.payload })),
      listApps: os
        .route({ method: "GET", path: "/apps", operationId: "listRegistryApps" })
        .input(z.object({ limit: z.number().optional() }))
        .handler(async () => ({ apps: [] })),
    };
    await mountMcpRoute(app, {
      getApiRouter: () => apiRouter,
      config: { title: "Test MCP" } as never,
      getEffectContext: () => ({}),
    });
  });

  const callCatalog = async (args: Record<string, unknown> = {}) => {
    const res = await app.request(
      "/api/mcp",
      rpc("tools/call", { name: "catalog_search", arguments: args }),
    );
    expect(res.status).toBe(200);
    const body = await jsonRpcBody(res);
    expect(body.result.isError).toBeUndefined();
    return JSON.parse(body.result.content[0].text) as {
      totalTools: number;
      approxListTokens: number;
      matched: number;
      remaining: number;
      next: number | null;
      tools: Array<{ name: string; tokens: number; readOnly: boolean; description: string }>;
    };
  };

  it("advertises catalog_search in tools/list as a read-only tool", async () => {
    const body = await jsonRpcBody(await app.request("/api/mcp", rpc("tools/list")));
    const tools = body.result.tools as Array<{
      name: string;
      annotations?: { readOnlyHint?: boolean };
    }>;
    const catalog = tools.find((tool) => tool.name === "catalog_search");
    expect(catalog).toBeDefined();
    expect(catalog?.annotations?.readOnlyHint).toBe(true);
    expect(tools.length).toBe(4);
  });

  it("pages the whole catalog with token estimates when no query is given", async () => {
    const page = await callCatalog({ limit: 2 });
    expect(page.totalTools).toBe(3);
    expect(page.matched).toBe(3);
    expect(page.tools).toHaveLength(2);
    expect(page.next).toBe(2);
    expect(page.remaining).toBe(1);
    expect(page.approxListTokens).toBeGreaterThan(0);
    for (const entry of page.tools) {
      expect(entry.tokens).toBeGreaterThan(0);
      expect(typeof entry.description).toBe("string");
    }
  });

  it("ranks name segments above nothing and filters non-matches", async () => {
    const result = await callCatalog({ query: "echo" });
    expect(result.matched).toBe(1);
    expect(result.tools[0]?.name).toBe("echo");
    expect(result.next).toBeNull();
  });

  it("resumes from a page offset", async () => {
    const first = await callCatalog({ limit: 2 });
    const second = await callCatalog({ limit: 2, offset: first.next ?? undefined });
    expect(second.tools).toHaveLength(1);
    expect(second.next).toBeNull();
    expect(second.remaining).toBe(0);
    const names = new Set([...first.tools, ...second.tools].map((tool) => tool.name));
    expect(names.size).toBe(3);
  });

  it("marks GET-derived tools read-only in the catalog", async () => {
    const result = await callCatalog({ query: "listRegistryApps" });
    expect(result.tools[0]?.name).toBe("listRegistryApps");
    expect(result.tools[0]?.readOnly).toBe(true);
  });

  it("follows a router swap to the new generation's catalog", async () => {
    apiRouter = {
      ping: os
        .route({ method: "POST", path: "/ping", operationId: "ping" })
        .input(z.object({ nonce: z.string() }))
        .handler(async ({ input }) => ({ pong: input.nonce })),
    };

    const result = await callCatalog({});
    expect(result.totalTools).toBe(1);
    expect(result.tools[0]?.name).toBe("ping");
  });

  it("surfaces a catalog summary on the descriptor after the first MCP request", async () => {
    await closeMcpServer();
    app = new Hono<HonoEnv>();
    await mountMcpRoute(app, {
      getApiRouter: () => apiRouter,
      config: { title: "Test MCP" } as never,
      getEffectContext: () => ({}),
    });
    const before = buildMcpDescriptor("https://host.example");
    expect(before?.catalog).toBeUndefined();

    await callCatalog({ query: "echo" });

    const after = buildMcpDescriptor("https://host.example");
    const catalog = after?.catalog as {
      searchTool: string;
      tools: number;
      approxListTokens: number;
    };
    expect(catalog.searchTool).toBe("catalog_search");
    expect(catalog.tools).toBe(3);
    expect(catalog.approxListTokens).toBeGreaterThan(0);
  });

  it("yields the tool name to a procedure that claims it", async () => {
    const clashRouter = {
      catalog_search: os
        .route({ method: "POST", path: "/catalog-search", operationId: "catalog_search" })
        .input(z.object({ query: z.string() }))
        .handler(async ({ input }) => ({ q: input.query })),
    };
    const clashApp = new Hono<HonoEnv>();
    await mountMcpRoute(clashApp, {
      getApiRouter: () => clashRouter,
      config: { title: "Clash MCP" } as never,
      getEffectContext: () => ({}),
    });

    const list = await jsonRpcBody(await clashApp.request("/api/mcp", rpc("tools/list")));
    const names = (list.result.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(names).toEqual(["catalog_search"]);

    const call = await clashApp.request(
      "/api/mcp",
      rpc("tools/call", { name: "catalog_search", arguments: { query: "hello" } }),
    );
    const body = await jsonRpcBody(call);
    expect(body.result.structuredContent).toEqual({ q: "hello" });
  });
});
