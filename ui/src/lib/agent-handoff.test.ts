import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentConnectorPrompt,
  customizeTaskPrompt,
  DEV_FALLBACK_HOST_ORIGIN,
  resolveMcpOrigin,
  runtimeOrigin,
  SAFETY_LINE,
  startDeeplinks,
  startPrompt,
} from "./agent-handoff";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runtimeOrigin", () => {
  it("prefers the runtime hostUrl and strips trailing slashes", () => {
    expect(runtimeOrigin({ hostUrl: "https://everything.dev/" })).toBe("https://everything.dev");
  });

  it("falls back empty on the server when no hostUrl is configured", () => {
    expect(runtimeOrigin({ hostUrl: null })).toBe("");
    expect(runtimeOrigin(undefined)).toBe("");
  });
});

describe("resolveMcpOrigin — the MCP endpoint's origin precedence (#1596)", () => {
  it("the served hostUrl wins, trailing slashes trimmed", () => {
    expect(resolveMcpOrigin({ hostUrl: "https://runtime.dev/", env: "development" })).toBe(
      "https://runtime.dev",
    );
  });

  it("dev without a hostUrl falls back to the host process's base port — not the API child", () => {
    expect(resolveMcpOrigin({ hostUrl: null, env: "development" })).toBe(DEV_FALLBACK_HOST_ORIGIN);
    expect(DEV_FALLBACK_HOST_ORIGIN).toBe("http://localhost:3000");
  });

  it("non-dev without a hostUrl reads the page origin", () => {
    vi.stubGlobal("window", { location: { origin: "https://served.example" } });
    expect(resolveMcpOrigin({ hostUrl: null, env: "production" })).toBe("https://served.example");
    expect(resolveMcpOrigin(undefined)).toBe("https://served.example");
  });

  it("empty on the server with no config", () => {
    expect(resolveMcpOrigin({ hostUrl: null, env: "production" })).toBe("");
  });
});

describe("agentConnectorPrompt", () => {
  it("names the agent entry points and the safety line", () => {
    const prompt = agentConnectorPrompt("https://everything.dev");
    expect(prompt).toBe(
      [
        "Read https://everything.dev/llms.txt and connect to https://everything.dev/api/mcp.",
        "Help me inspect, customize, and build on this runtime.",
        SAFETY_LINE,
      ].join("\n"),
    );
  });

  it("the MCP endpoint resolves from the runtime config, not the page origin", () => {
    const prompt = agentConnectorPrompt("http://localhost:3003", {
      hostUrl: "http://localhost:3000",
      env: "development",
    });
    expect(prompt).toContain("connect to http://localhost:3000/api/mcp.");
    expect(prompt).not.toContain("localhost:3003/api/mcp");
    expect(prompt).toContain(SAFETY_LINE);
  });
});

describe("customizeTaskPrompt", () => {
  it("builds each task prompt from the runtime origin", () => {
    expect(customizeTaskPrompt("change-page", "https://everything.dev")).toContain(
      "https://everything.dev/skills/everything-dev/ui-integration/SKILL.md",
    );
    expect(customizeTaskPrompt("swap-capability", "https://everything.dev")).toContain(
      "https://everything.dev/skills/everything-dev/plugin-development/SKILL.md",
    );
    expect(customizeTaskPrompt("tenant-variant", "https://everything.dev")).toContain(
      "https://everything.dev/api/docs/book/12-tenancy-and-direction",
    );
  });

  it("ends every task prompt with the safety line", () => {
    for (const task of ["change-page", "swap-capability", "tenant-variant"] as const) {
      expect(
        customizeTaskPrompt(task, "https://everything.dev").endsWith(
          "Use bos login when needed; ask before publishing or spending.",
        ),
      ).toBe(true);
    }
  });
});

describe("startPrompt (#1462)", () => {
  it("composes the payload from the visitor's own idea and the runtime origin", () => {
    expect(startPrompt("https://everything.dev", "a recipe box for my kitchen")).toBe(
      [
        "Read https://everything.dev/skill.md and build me a recipe box for my kitchen.",
        SAFETY_LINE,
      ].join("\n"),
    );
  });

  it("never ships a hardcoded example as the payload — an empty idea falls back to a neutral goal", () => {
    const payload = startPrompt("https://everything.dev", "   ");
    expect(payload).toContain("build me start a new app of my own.");
    expect(payload).not.toContain("personal website");
  });
});

describe("startDeeplinks (#1462)", () => {
  it("encodes the exact payload into every chip href — one source, no drift", () => {
    const prompt = startPrompt("https://everything.dev", "a plant watering log");
    const links = startDeeplinks(prompt);
    const encoded = encodeURIComponent(prompt);
    expect(links.map((l) => l.testId)).toEqual([
      "start.deeplink-claude",
      "start.deeplink-chatgpt",
      "start.deeplink-cursor",
      "start.deeplink-grok",
      "start.deeplink-claude-protocol",
      "start.deeplink-codex-protocol",
      "start.deeplink-cursor-protocol",
    ]);
    expect(links.map((l) => l.href)).toEqual([
      `https://claude.ai/new?q=${encoded}`,
      `https://chatgpt.com/?q=${encoded}`,
      `https://cursor.com/link/prompt?text=${encoded}`,
      `https://grok.com/?q=${encoded}`,
      `claude://?q=${encoded}`,
      `codex://?q=${encoded}`,
      `cursor://?text=${encoded}`,
    ]);
  });
});
