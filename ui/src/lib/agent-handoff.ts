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

export function landingPrompt(origin: string, runtimeConfig?: McpOriginSource | null): string {
  return buildAgentPrompt({
    origin,
    mcpEndpoint: `${resolveMcpOrigin(runtimeConfig) || origin}/api/mcp`,
    detail:
      "Walk me through starting an app of my own on this runtime — or customizing the one I'm looking at.",
  });
}

export const TERMINAL_NOTE = "Prefer the terminal? npx everything-dev init";

export function startPrompt(origin: string, idea: string): string {
  const goal = idea.trim() || "start a new app of my own";
  return [`Read ${origin}/skill.md and build me ${goal}.`, SAFETY_LINE].join("\n");
}

export interface StartDeeplink {
  label: string;
  href: string;
  testId: string;
}

const START_DEEPLINKS: Array<{ label: string; testId: string; base: string }> = [
  { label: "Claude", testId: "start.deeplink-claude", base: "https://claude.ai/new?q=" },
  { label: "ChatGPT", testId: "start.deeplink-chatgpt", base: "https://chatgpt.com/?q=" },
  {
    label: "Cursor",
    testId: "start.deeplink-cursor",
    base: "https://cursor.com/link/prompt?text=",
  },
  { label: "Grok", testId: "start.deeplink-grok", base: "https://grok.com/?q=" },
];

const START_PROTOCOL_DEEPLINKS: Array<{ label: string; testId: string; base: string }> = [
  { label: "Claude app", testId: "start.deeplink-claude-protocol", base: "claude://?q=" },
  { label: "Codex app", testId: "start.deeplink-codex-protocol", base: "codex://?q=" },
  { label: "Cursor app", testId: "start.deeplink-cursor-protocol", base: "cursor://?text=" },
];

export function startDeeplinks(prompt: string): StartDeeplink[] {
  const encoded = encodeURIComponent(prompt);
  const chip = ({ label, testId, base }: { label: string; testId: string; base: string }) => ({
    label,
    testId,
    href: `${base}${encoded}`,
  });
  return [...START_DEEPLINKS, ...START_PROTOCOL_DEEPLINKS].map(chip);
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
