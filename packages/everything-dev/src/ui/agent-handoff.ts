import { DEFAULT_HOST_PORT } from "../infra/ports-constants";

export const SAFETY_LINE = "Use bos login when needed; ask before publishing or spending.";

export const DEV_FALLBACK_HOST_ORIGIN = `http://localhost:${DEFAULT_HOST_PORT}`;

export interface McpOriginSource {
  hostUrl?: string | null;
  env?: string | null;
}

export function resolveMcpOrigin(runtimeConfig?: McpOriginSource | null): string {
  const hostUrl = runtimeConfig?.hostUrl;
  if (hostUrl) return hostUrl.replace(/\/+$/, "");
  if (runtimeConfig?.env === "development") return DEV_FALLBACK_HOST_ORIGIN;
  if (typeof window !== "undefined") return window.location.origin;
  return "";
}

export interface AgentPromptInput {
  readonly origin: string;
  readonly mcpEndpoint: string;
  readonly page?: string | null;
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
