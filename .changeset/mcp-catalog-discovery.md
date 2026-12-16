---
"everything-dev": minor
---

The MCP surface budgets itself (ADR 0076): the MCP server registers a `catalog_search` meta-tool that ranks tools by name and description with per-tool token-size estimates, so agents can find and size tools without pulling every schema from `tools/list`. `/.well-known/mcp.json` gains a catalog summary (tool count + estimated `tools/list` size; names stay behind auth). Scaffolded `llms.txt`/`skill.md` and the `talk-to-the-app` skill document both.
