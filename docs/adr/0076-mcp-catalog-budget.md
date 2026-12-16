# 0076 — The MCP surface budgets itself: catalog search before full listings

Date: 2026-12-14
Status: Accepted

Depends on: ADR 0073 (agent-surface positioning — the API is the product agents talk to), ADR 0051 amendment #1141 (MCP calls follow the serving generation), the `talk-to-the-app` skill (the auth posture: the tool catalog is disclosed only to authenticated callers).

## Context

Every procedure in the composed API router becomes an MCP tool automatically (`McpRegistrar` over the router, ADR 0051's serving cell). That surface only grows: each plugin adds routes, each route adds a tool, and `tools/list` returns every declaration — name, description, and full JSON Schema — in one response. An agent that just wants the two registry reads must either pull the whole catalog into context or skip MCP and read the OpenAPI spec by hand. Either way the agent pays for discovery in tokens that scale with the composition, not with the task.

The rat-stack reference ([ratstack.sh](https://ratstack.sh)) solves the same problem for its capability surface with budgeted discovery: a search tool over the catalog, paged results, per-tool size estimates (4 characters ≈ 1 token), and a public descriptor that tells the agent what the full listing would cost before it asks for it. The pattern fits our harness ecosystem — the same shape exists in the coding agents this platform targets.

## Decision

**The MCP surface carries its own budget: a `catalog_search` tool on the server itself, and a catalog summary on the discovery descriptor.**

1. `catalog_search` is a meta-tool registered on the same `McpServer` as the procedure tools, after `registrar.register`. It ranks catalog entries by name segments first, then description words; results are paged (`limit`, `offset`, `next`, `remaining`) and carry `tokens` per tool — an estimate of that tool's `tools/list` declaration size, not of its response. It never exposes schemas; finding a name leads to `tools/call`.
2. The catalog is built from the registrar's *registered* tools — exactly what `tools/list` would return for that generation — and memoized per router object, so it follows the dev adopt like every other serving seam (#1141). The registrar runs per request; the catalog build runs once per generation.
3. The descriptor (`GET /.well-known/mcp.json`) gains a summary — tool count and estimated full-`tools/list` size in tokens — populated after the first MCP request of a generation. Counts only: tool names stay behind auth (the catalog is not disclosed to unauthenticated callers).
4. If a procedure's `operationId` claims `catalog_search`, the procedure wins: the meta-tool is skipped with a warning, not a collision error. The catalog stays a convenience; it must never break a composition.

## Consequences

**Positive.**

- Discovery cost scales with the query, not the composition: an agent can find and size two tools without loading two hundred schemas.
- The descriptor answers "is `tools/list` affordable?" before authentication — counts and bytes are safe to publish, names are not.
- The catalog derives from the registrar itself, so it cannot drift from what `tools/list` serves.

**Negative / accepted costs.**

- Token estimates are approximations (4 chars/token on the declaration JSON), published as `approx*`; clients budget with slack.
- The catalog excludes `catalog_search` itself, so the estimate undercounts by one small declaration.
- The summary appears only after a first MCP request; a fresh boot advertises no catalog until then.

## References

- The tool: `host/src/services/mcp.ts` (`CATALOG_TOOL_NAME`, `registerCatalogSearchTool`), `host/src/services/mcp-catalog.ts` (catalog build, scoring, paging).
- The wire tests: `host/tests/unit/mcp-endpoint.test.ts` (the "mcp catalog search" block).
- The discovery surfaces updated in the same change: `ui/public/llms.txt`, `ui/public/skill.md`, and the scaffold templates in `packages/everything-dev/src/services/scaffold/init.ts`.
- The pattern's origin: rat-stack's capability catalog ([ratstack.sh/llms.txt](https://ratstack.sh/llms.txt) — per-call sizes, budgeted discovery, code-mode search).
