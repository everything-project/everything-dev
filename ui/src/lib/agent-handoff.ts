export {
  buildAgentPrompt,
  DEV_FALLBACK_HOST_ORIGIN,
  type McpOriginSource,
  resolveMcpOrigin,
  SAFETY_LINE,
} from "everything-dev/ui/agent-handoff";

import {
  buildAgentPrompt,
  type McpOriginSource,
  resolveMcpOrigin,
  SAFETY_LINE,
} from "everything-dev/ui/agent-handoff";

export interface RuntimeOriginSource {
  hostUrl?: string | null;
}

export function runtimeOrigin(runtimeConfig?: RuntimeOriginSource | null): string {
  const hostUrl = runtimeConfig?.hostUrl;
  if (hostUrl) return hostUrl.replace(/\/+$/, "");
  if (typeof window !== "undefined") return window.location.origin;
  return "";
}

export function agentConnectorPrompt(
  origin: string,
  runtimeConfig?: McpOriginSource | null,
): string {
  return buildAgentPrompt({
    origin,
    mcpEndpoint: `${resolveMcpOrigin(runtimeConfig) || origin}/api/mcp`,
    detail: "Help me inspect, customize, and build on this runtime.",
  });
}

export type CustomizeTask = "change-page" | "swap-capability" | "tenant-variant";

export function customizeTaskPrompt(task: CustomizeTask, origin: string): string {
  switch (task) {
    case "change-page":
      return [
        `Read ${origin}/llms.txt and ${origin}/skills/everything-dev/ui-integration/SKILL.md.`,
        "Help me replace this page's UI in a child runtime while inheriting the rest of the platform.",
        SAFETY_LINE,
      ].join("\n");
    case "swap-capability":
      return [
        `Read ${origin}/llms.txt and ${origin}/skills/everything-dev/plugin-development/SKILL.md.`,
        "Help me replace one composed capability in a child runtime without forking the platform.",
        SAFETY_LINE,
      ].join("\n");
    case "tenant-variant":
      return [
        `Read ${origin}/llms.txt and ${origin}/api/docs/book/12-tenancy-and-direction.`,
        "Help me design a tenant-specific UI variant while keeping the shared host core fixed.",
        SAFETY_LINE,
      ].join("\n");
  }
}
