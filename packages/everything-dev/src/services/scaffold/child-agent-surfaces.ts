import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { frameworkRepoUrl } from "../framework-home";

export interface ChildAgentSurfaceApp {
  title?: string;
  account?: string;
  repository?: string;
}

export function childAgentSurfaceApp(config: Record<string, unknown>): ChildAgentSurfaceApp {
  const pick = (key: string): string | undefined =>
    typeof config[key] === "string" ? (config[key] as string) : undefined;
  return { title: pick("title"), account: pick("account"), repository: pick("repository") };
}

export function childSurfaceTitle(app: ChildAgentSurfaceApp): string {
  return app.title ?? app.account ?? "app";
}

export function childSurfaceRepository(repository: string | undefined): string {
  return repository && repository !== frameworkRepoUrl() ? repository : "";
}

export const WORKFLOW_SKILLS_SUMMARY =
  "This repo ships agent workflow skills in `.agents/skills/` — the ordered development flow (grill → spec → tickets → implement/tdd → code-review).";

const WORKFLOW_SKILLS_MARKER = "everything-dev-app";
const WORKFLOW_SKILLS_NOTE = `

## Workflow skills

${WORKFLOW_SKILLS_SUMMARY} Start with \`/everything-dev-app\` to orient and pick the right next step. See \`AGENTS.md\` → Workflow Skills.
`;
export function buildChildLlmsTxt(title: string, sizes?: { skillMdBytes?: number }): string {
  const skillMdSize = sizes?.skillMdBytes
    ? ` (~${Math.max(1, Math.round(sizes.skillMdBytes / 1024))} kB)`
    : "";
  return `# ${title}

> Application running on the everything.dev runtime.

## Skills

- [Skill](${`/skill.md`})${skillMdSize}: Agent-ready prompt for talking to, running, editing, and publishing this runtime.
- [Connect your agent](/connect): MCP setup, API keys, and \`bos login\`.
- [Customize](/customize): change a page, swap a capability, or create a tenant variant.
- Workflow skills (in the repo): \`.agents/skills/\` — start with \`everything-dev-app\` for the ordered development flow.

## Runtime

- [Deploys](/deploys) and [Composition map](/composition-map) appear when those plugins are composed (session required).

## API

- [OpenAPI docs](/api): Interactive API reference (Scalar)
- [OpenAPI spec](/api/spec.json): Machine-readable OpenAPI JSON
- [oRPC RPC](/api/rpc): Typed JSON-RPC endpoint for all API procedures
- [Plugin RPC](/api/rpc/auth): Auth plugin RPC (session, NEAR SIWN, relay, API keys, organizations)

## MCP

- [MCP server](/api/mcp): Model Context Protocol server (Streamable HTTP, stateless). Auto-generates tools from the API's OpenAPI spec.
- \`catalog_search\`: a tool on the MCP server itself — search every tool by name and description with per-tool token-size estimates, before pulling the full \`tools/list\`. Call it via MCP \`tools/call\`; omit \`query\` to page the whole catalog.
- [MCP discovery](/.well-known/mcp.json): JSON descriptor with server name, endpoint URL, and auth scheme — plus a catalog summary (tool count and estimated \`tools/list\` size in tokens, populated after the first MCP request; tool names stay behind auth).
- [Agent card](/.well-known/agent-card.json): the A2A discovery card — name, MCP endpoint, auth scheme, and the skill/spec links an agent harness auto-discovers.

## Auth

Authenticate to the API using an API key (every surface — REST, RPC, MCP — requires a session or key; anonymous requests get \`401\`):

1. Sign in with your NEAR wallet (SIWN) at the website — or run \`bos login\` from a machine with a browser.
2. Go to **Settings → API Keys** at \`/settings/api-keys\`.
3. Create a key — the full secret (\`api_...\`) is shown once.
4. Pass it on every request: \`x-api-key: api_your_key_here\`

The \`x-api-key\` header works for \`/api/*\` (REST), \`/api/rpc/*\` (oRPC), and \`/api/mcp\` (MCP).

## Source

- \`AGENTS.md\` at this app's repo root: the operational contract for agents working in the repo — invariants, quick commands, and the workflow-skills list.
- \`.agents/skills/\` in the repo: workflow skills — start with \`everything-dev-app\`.
`;
}
export function buildChildSkillMd(title: string, repository: string): string {
  const repoLink = repository
    ? `- [Repository](${repository}): clone it and read \`AGENTS.md\` at the repo root — the operational contract for working in the repo. Workflow skills live in \`.agents/skills/\` (start with \`everything-dev-app\`).`
    : `- Clone the repository and read \`AGENTS.md\` at the repo root — the operational contract for working in the repo. Workflow skills live in \`.agents/skills/\` (start with \`everything-dev-app\`).`;

  return `# ${title} skill

Use this when you want an agent to run, edit, and publish **${title}** — an everything.dev app composed at runtime from \`bos.app.ts\`.

There are two ways to work with this app:

1. **Talk to the app** — use the API via MCP or REST to read/write data without cloning anything.
2. **Clone and modify** — clone the repository, run locally, edit code, and publish.

## Mode 1: Talk to the app

### MCP endpoint

\`\`\`
POST /api/mcp
\`\`\`

Transport: Streamable HTTP (stateless). Connect your MCP client to \`{origin}/api/mcp\` to discover all available tools automatically.

Before pulling the full \`tools/list\`, you can call the server's own \`catalog_search\` tool (via MCP \`tools/call\`) — it ranks tools by name and description and reports each tool's token-size estimate, so you can pick the right call without loading every schema. Omit \`query\` to page the whole catalog. \`GET /.well-known/mcp.json\` carries the same budget as a summary (tool count + estimated \`tools/list\` size).

### Authentication

Every API surface (REST, RPC, MCP) requires a session or an API key — anonymous
requests get \`401\`. Use an **API key**:

1. Sign in with your NEAR wallet at the website (SIWN).
2. Navigate to **Settings → API Keys** at \`/settings/api-keys\`.
3. Create a key — the full secret (\`api_...\`) is shown once.
4. Pass it on every request: \`x-api-key: api_your_key_here\`

Or from a machine with a browser: \`bos login\` — one approval, and the CLI
persists an API key in \`.bos/session.json\` for headless use.

Setup walkthrough: \`/connect\` — client config snippets and the sign-in → API-key flow.
To make the runtime yours: \`/customize\` — change a page, swap a capability, create a tenant variant.

### Deep dive

The full API/auth skill is served by this app at
\`{origin}/skills/everything-dev/talk-to-the-app/SKILL.md\` (MCP, REST, RPC,
API keys, troubleshooting refusals).

### REST / OpenAPI

- **API docs**: \`GET /api\`
- **OpenAPI spec**: \`GET /api/spec.json\`
- **oRPC RPC**: \`POST /api/rpc/{procedure}\`
- **MCP discovery**: \`GET /.well-known/mcp.json\`
- **Agent card**: \`GET /.well-known/agent-card.json\`

## Mode 2: Clone and modify

### TanStack Intent

- Registry entry: \`https://tanstack.com/intent/registry/everything-dev\`
- In this repo: \`pnpm dlx @tanstack/intent@latest load everything-dev#<skill>\` — \`pnpm exec intent list\` shows the installed skills and their ids
- Fresh machine (no repo yet): the registry resolves only inside a scaffolded project — run \`bos init\` first (skills ship in \`.agents/skills/\`), or load globally: \`npx @tanstack/intent@latest load everything-dev#<skill> --global\`

### Read AGENTS.md first

After cloning, read **\`AGENTS.md\`** at the repo root — the operational contract for this repo (invariants, quick commands, workflow skills). Start with \`everything-dev-app\` in \`.agents/skills/\`.

### Workflow skills

The repo ships agent workflow skills in \`.agents/skills/\` — start with \`everything-dev-app\` for the ordered development flow (grill → spec → tickets → implement/tdd → code-review).

### Architecture note

Remotes in \`bos.app.ts\` are code bundles loaded via Module Federation — the host serves the UI and the API process composes the API plugins in-process. In \`bos dev\` each unit runs in its own child process; remotes never share a process with your database secrets.

### Run locally

\`\`\`bash
bos install
bos dev
\`\`\`

Open the app and sign in with the wallet that owns \`account\` — the seed phase
provisions it as the app's admin. If \`bos.app.ts\` has no account yet,
\`bos login\` binds the approving wallet as the owner.

### Publish

\`\`\`bash
bos deploy
\`\`\`

## Source

${repoLink}
`;
}

const CHILD_AGENT_SURFACE_PATHS = ["ui/public/skill.md", "ui/public/llms.txt"] as const;

export function expectedChildSkillMd(app: ChildAgentSurfaceApp): string {
  return buildChildSkillMd(childSurfaceTitle(app), childSurfaceRepository(app.repository));
}

export function expectedChildLlmsTxt(app: ChildAgentSurfaceApp, skillMdBytes?: number): string {
  return buildChildLlmsTxt(childSurfaceTitle(app), { skillMdBytes });
}

export function driftedChildAgentSurfaces(projectDir: string): string[] {
  const frameworkUrl = frameworkRepoUrl();
  const drifted: string[] = [];
  for (const destPath of CHILD_AGENT_SURFACE_PATHS) {
    const surfacePath = join(projectDir, destPath);
    if (!existsSync(surfacePath)) continue;
    if (readFileSync(surfacePath, "utf-8").includes(frameworkUrl)) drifted.push(destPath);
  }
  return drifted;
}

export function repairChildAgentSurfaces(projectDir: string, app: ChildAgentSurfaceApp): string[] {
  const drifted = driftedChildAgentSurfaces(projectDir);
  if (drifted.length === 0) return [];
  const skillMdPath = join(projectDir, "ui", "public", "skill.md");
  if (drifted.includes("ui/public/skill.md")) {
    writeFileSync(skillMdPath, expectedChildSkillMd(app));
  }
  if (drifted.includes("ui/public/llms.txt")) {
    const skillMdBytes = existsSync(skillMdPath) ? statSync(skillMdPath).size : undefined;
    writeFileSync(
      join(projectDir, "ui", "public", "llms.txt"),
      expectedChildLlmsTxt(app, skillMdBytes),
    );
  }
  return drifted;
}

export function personalizeAgentSurfaces(destination: string, app: ChildAgentSurfaceApp): void {
  const publicDir = join(destination, "ui", "public");
  if (!existsSync(publicDir)) {
    mkdirSync(publicDir, { recursive: true });
  }

  const skillMdPath = join(publicDir, "skill.md");
  if (!existsSync(skillMdPath)) {
    writeFileSync(skillMdPath, expectedChildSkillMd(app));
  }
  const skillMdBytes = statSync(skillMdPath).size;

  const llmsTxtPath = join(publicDir, "llms.txt");
  if (!existsSync(llmsTxtPath)) {
    writeFileSync(llmsTxtPath, expectedChildLlmsTxt(app, skillMdBytes));
  }

  for (const agentFilePath of [llmsTxtPath, skillMdPath]) {
    const content = readFileSync(agentFilePath, "utf-8");
    if (content.includes(WORKFLOW_SKILLS_MARKER)) continue;
    writeFileSync(agentFilePath, `${content.replace(/\n*$/, "\n")}${WORKFLOW_SKILLS_NOTE}`);
  }
}
