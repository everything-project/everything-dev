import { DEFAULT_HOST_PORT } from "../infra/ports";

export const SAFETY_LINE = "Use bos login when needed; ask before publishing or spending.";

/** The dev fallback for an MCP origin when the runtime config carries no
 * hostUrl — the same port constant the CLI's port allocation uses
 * (contract.ts's DEFAULT_HOST_PORT derivation; `bos dev --port N` shifts the
 * whole block, and a served config always carries hostUrl, so this fallback
 * only fires for configs built client-side without the served payload). */
export const DEV_FALLBACK_HOST_ORIGIN = `http://localhost:${DEFAULT_HOST_PORT}`;

export interface McpOriginSource {
  hostUrl?: string | null;
  env?: string | null;
}

/**
 * Where `/api/mcp` is actually mounted: the host process (base port in dev,
 * NOT the API child on N+1 — #1596). Precedence: the served config's hostUrl
 * (always present when the payload comes from the host) → the dev fallback
 * → the page origin (in production the page is served by the host).
 */
export function resolveMcpOrigin(runtimeConfig?: McpOriginSource | null): string {
  const hostUrl = runtimeConfig?.hostUrl;
  if (hostUrl) return hostUrl.replace(/\/+$/, "");
  if (runtimeConfig?.env === "development") return DEV_FALLBACK_HOST_ORIGIN;
  if (typeof window !== "undefined") return window.location.origin;
  return "";
}

export interface AgentPromptInput {
  /** The runtime's public origin — the /llms.txt entry point reads from it. */
  readonly origin: string;
  /** The absolute MCP endpoint the prompt tells the agent to connect to. */
  readonly mcpEndpoint: string;
  /** The page the agent is looking at, when the prompt is page-scoped. */
  readonly page?: string | null;
  /** A one-line job description when the prompt is not page-scoped. */
  readonly detail?: string | null;
}

export function buildAgentPrompt(input: AgentPromptInput): string {
  const lines = [`Read ${input.origin}/llms.txt and connect to ${input.mcpEndpoint}.`];
  if (input.page) {
    lines.push(`The current page is ${input.page}. Help me understand and customize it.`);
  } else if (input.detail) {
    lines.push(input.detail);
  }
  lines.push(SAFETY_LINE);
  return lines.join("\n");
}
