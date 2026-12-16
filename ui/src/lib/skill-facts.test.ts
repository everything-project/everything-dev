import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildAgentPrompt, DEV_FALLBACK_HOST_ORIGIN, resolveMcpOrigin } from "./agent-handoff";

const skillMd = readFileSync(new URL("../../public/skill.md", import.meta.url), "utf-8");

describe("the served skill.md facts table agrees with the agent-handoff source (#1596/#1611)", () => {
  it("the MCP endpoint row names the host process's base-port origin, derived from the module", () => {
    const mcpRow = skillMd
      .split("\n")
      .find((line) => line.includes("/api/mcp") && line.includes("MCP endpoint"));
    expect(mcpRow, "the facts table keeps its MCP endpoint row").toBeDefined();
    expect(mcpRow).toContain(`${DEV_FALLBACK_HOST_ORIGIN}/api/mcp`);
    expect(mcpRow).toContain("the host process");
  });

  it("the brief never sends an agent to the API child for MCP", () => {
    expect(skillMd).not.toContain("localhost:3001/api/mcp");
  });

  it("the brief's production MCP pattern is what the prompts embed", () => {
    const origin = "https://runtime.example";
    const prompt = buildAgentPrompt({
      origin,
      mcpEndpoint: `${resolveMcpOrigin({ hostUrl: origin, env: "production" })}/api/mcp`,
      detail: "connect",
    });
    expect(prompt).toContain(`${origin}/api/mcp`);
    const mcpRow = skillMd.split("\n").find((line) => line.includes("/api/mcp"));
    expect(mcpRow).toContain("POST <origin>/api/mcp");
  });

  it("the share-link row names the stage deploy command and its credential", () => {
    const stageRow = skillMd.split("\n").find((line) => line.includes("bos stage deploy"));
    expect(stageRow, "the facts table keeps its Share link row").toBeDefined();
    expect(stageRow).toContain("bos stage deploy <name>");
    expect(stageRow).toContain("FLY_API_TOKEN");
  });
});
