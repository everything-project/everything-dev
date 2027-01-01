import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { renderCliReference } from "../packages/everything-dev/src/cli/reference";
import {
  bosEnvRegistry,
  renderEnvReference,
} from "../packages/everything-dev/src/services/env-registry";

const rootDir = join(import.meta.dirname, "..");

const scanDirs = ["packages/everything-dev/src", "host/src", "packages/every-plugin/src"];
const tsFiles = (dir) => {
  const out = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, name.name);
    if (name.isDirectory()) out.push(...tsFiles(full));
    else if (/\.ts$/.test(name.name) && !/\.test\.|\.gen\./.test(name.name)) out.push(full);
  }
  return out;
};

const envRegistryGuard = () => {
  const registered = new Set(bosEnvRegistry.map((entry) => entry.name));
  const unknown = new Map();
  for (const dir of scanDirs) {
    const abs = join(rootDir, dir);
    if (!existsSync(abs)) continue;
    for (const file of tsFiles(abs)) {
      const source = readFileSync(file, "utf-8");
      for (const match of source.matchAll(/\bBOS_[A-Z][A-Z0-9_]*\b/g)) {
        const name = match[0];
        if (name.endsWith("_")) continue;
        if (registered.has(name)) continue;
        if (!unknown.has(name)) unknown.set(name, []);
        unknown.get(name).push(file.replace(`${rootDir}/`, ""));
      }
    }
  }
  if (unknown.size > 0) {
    for (const [name, files] of unknown) {
      console.error(`Unregistered env variable ${name} — read in ${files.join(", ")}`);
      console.error("Register it in packages/everything-dev/src/services/env-registry.ts");
    }
    return false;
  }
  return true;
};

const CURATED_NOTES: Record<string, string> = {
  dev: [
    "A ui-local session renders through SSR without a flag (plan 078); `--no-ssr` opts out to a web-only build + CSR shell (`--ssr` is a compat no-op). Remote ui sessions keep the CSR shell — production renders unpinned remotes client-side too.",
    "",
    "```bash",
    "bos dev                   # full local (all services)",
    "bos dev --api remote      # UI-only mode, use remote API",
    "bos dev --ui remote       # API-only mode, use remote UI",
    "bos dev --proxy           # local host proxies to remote API/UI",
    "bos dev --remote-plugins auth --remote-plugins registry  # force specific plugins remote (repeatable flag)",
    "```",
  ].join("\n"),
  start: [
    "```bash",
    "bos start                          # production, auto-detects env",
    "bos start --env staging            # staging mode",
    "bos start --account myapp.near     # tenant override",
    "```",
  ].join("\n"),
  build: [
    "`--packages` accepts a comma-separated key list, `all` (default), or `local`. `local` selects only entries whose `development` field starts with `local:`, so the build set auto-tracks whatever apps and plugins live in this repo. CI deploy invokes `bos deploy --packages local` instead of a hand-maintained CSV. (`--deploy` is retired on build — `bos deploy` runs the full train.)",
    "",
    "```bash",
    "bos build                       # build all workspaces",
    "bos build --packages ui,api     # build specific packages (csv)",
    "bos build --packages local      # build only workspaces whose development starts with local:",
    "bos build --force               # force a rebuild",
    "```",
  ].join("\n"),
  config: [
    "```bash",
    "bos config        # print the authored config with env overrides applied",
    "bos config --full # print fully resolved config (extends + deep merge)",
    "```",
  ].join("\n"),
  check: [
    "Serving parity is `bos compose status`; served bytes are `bos verify`.",
    "",
    "```bash",
    "bos check        # one report, exit 1 on any red",
    "```",
  ].join("\n"),
  init: [
    "Identity is deferred: `bos login` stamps `account` into the authored config; the first `bos deploy` derives the domain from it. Workspaces come from `bos imports add`.",
    "",
    "```bash",
    "bos init                                # delta-only bos.app.ts + scaffolding, then install",
    "bos init my-app                         # positional = directory (and the app name)",
    "bos init --extends bos://account/gateway my-app   # from a specific parent",
    "bos init --no-install --json            # machine-readable result + timings",
    "```",
  ].join("\n"),
  import: [
    "Own workspaces locally — the one extension verb. Each named workspace (defaults: **ui** and **api**) copies the upstream subtree, three-way merges with snapshot-baselined classification, claims it in the authored config (`app.<ws>.development: local:<ws>`), registers the workspace glob, brings the root scaffold files only-if-absent, and extends the root scripts. Sources: a GitHub repo, a local directory, a `bos://` published runtime, or (default) the authored config's extends chain. Chain-resolved sources walk outward to the nearest ancestor above the authored config declaring the workspace; when the ancestor publishes source archives (`publish.sourcePublish`, ADR 0030) the import byte-sources from the pinned, SRI-verified archive. Diverging migration chains are reconciled; unresolvable conflicts hold the chain and gate the run (exit 1) unless `--yes`. One install + one types pass covers the whole run.",
    "",
    "```bash",
    "bos imports add                                           # own ui + api through the extends chain",
    "bos imports add ui --dry-run                              # preview the conflict report",
    "bos imports add plugins/auth --from bos://base.near/base  # chain of a published runtime",
    "bos imports add ui --from everything-project/everything-dev@v2.1.0 --yes",
    "```",
  ].join("\n"),
  publish: [
    "(`--deploy` and `--packages` are retired here — `bos deploy` runs the full train; its execution tier derives from the authored config.)",
    "",
    "```bash",
    "bos publish                          # republish the current authored config",
    "bos publish --dry-run                # preview what would be published",
    "bos publish --network testnet        # publish to testnet registry",
    "```",
  ].join("\n"),
  mfCheck: [
    "Verify Module Federation runtime compatibility across the published host + plugin config: fetches every `<remote>/mf-manifest.json`, asserts `metaData.pluginVersion` matches the host, and confirms each plugin provides the shared dependencies the host requires at compatible versions. Use after redeploying any plugin. When it fails, redeploy the lagging plugin via `cd plugins/<key> && pnpm run deploy && bos deploy --packages local`.",
  ].join("\n"),
  deploy: [
    "**Tiers (#1735):** with `ci.railway.service` (or an owned runtime image — a Dockerfile at the config root or `BOS_IMAGE`) the train is **self-deploy**: after the publish it runs the runtime-image leg, the optional smoke gate, and the Railway redeploy. Without one it is **hosted**: the train ends at the publish, the platform's shared host serves the config, and no `RAILWAY_TOKEN` is needed.",
    "",
    '**Image legs** (image / smoke / railway) report per-leg outcomes (✓ ok / – skipped / ✗ failed) and are tier-aware (ADR 0020/0021): a runtime that owns its image is "root" and must pin a digest before Railway; a runtime inheriting the universal image is "child" — its image ref derives from the platform release manifest (`release:` pin, ADR 0034). The deploy exits 0 whenever the config publishes and no leg failed. `ci.image` in an authored config fails the deploy with a migration pointer.',
    "",
    "```bash",
    "bos deploy                              # the full train, tiered by the authored config",
    "bos deploy --packages local             # build/upload only this repo's local workspaces",
    "bos deploy --no-build                   # republish the current dists, skip the build train",
    "bos deploy --service my-railway         # override the Railway service (makes the deploy self-deploy)",
    "```",
  ].join("\n"),
  login: [
    "`bos login` opens a browser (one approval), and that single approval mints the **scoped publish delegate** (a deploy key: `bundles:write` plus the publish-scoped signing credential for the config's account/gateway), binds the account, persists the delegate in `.bos/session.json` (gitignored), and registers the OutLayer custody wallet — the agent-owned publish identity. `bos deploy` signs the config publish with the delegate and the relayer sponsors the gas. The same session also grants API access (`x-api-key` on `/api/*`, `/api/rpc/*`, `/api/mcp`); headless/CI signs with the same delegate (printed once as `BOS_STORAGE_API_KEY=…`), no alternative credential path exists. Local-key escape hatches exist only as ADR 0079's hidden self tier. Sessions/keys expire (90 days by default); re-login is non-destructive; a failed key leg exits 1.",
    "",
    "```bash",
    "bos login          # browser approval → scoped publish delegate + custody wallet in .bos/session.json",
    "bos logout         # revoke the API key (best-effort) + delete the session handle",
    "```",
  ].join("\n"),
  secretsSet: [
    "The deploy console's secrets vault — sealed runtime secrets keyed by `(account, gateway, name)`, sealed at rest with the sealed-box cipher under a per-runtime KEK. Values are never echoed back — `list` shows names + set/missing status against the declared config only. Reserved names: `BOS_*` and `PORT` (the platform composes them into instance env).",
    "",
    "```bash",
    "bos secrets set AI_API_KEY      # hidden prompt → sealed into the vault",
    "bos secrets set AI_API_KEY --value sk-...   # non-interactive",
    "bos secrets list                # names + set/missing/undeclared, never values",
    "bos secrets remove AI_API_KEY   # confirmation prompt (skip with --yes)",
    "```",
  ].join("\n"),
  stageCredentials: [
    "Assemble the hosting credentials the stage orchestrator signs with. Probes the provider CLIs (`flyctl`, `neon`), reports what is set on the environment, and prints a paste-ready env block; values are suppressed on non-interactive stdout.",
    "",
    "```bash",
    "bos stage credentials          # probe + report; prints the manual mint commands",
    "bos stage credentials --mint   # also mint FLY_API_TOKEN and NEON_API_KEY",
    "```",
  ].join("\n"),
  pluginAdd: [
    "```bash",
    "bos plugin add local:plugins/my-plugin                         # local plugin",
    "bos plugin add bos://account/gateway                           # from BOS registry",
    "bos plugin add https://cdn.example.com/remoteEntry.js          # remote URL",
    "bos plugin add local:plugins/my-plugin --as my-alias           # with alias",
    "```",
  ].join("\n"),
  typesGen: [
    "Runs automatically on `pnpm install`, `bos dev`, `bos build`, `bos plugin add`, and `bos plugin remove`. Also the hermetic local-resolution step: it writes `.bos/bos.resolved-config.json` and regenerates the ui route tree, so a fresh checkout needs exactly one `bos types gen` before `pnpm typecheck` to match CI.",
    "",
    'Generated files: `api-types.gen.ts`, `auth-types.gen.ts` (ui, api, host), `plugins-types.gen.ts`, plus the **composition map** — `.bos/generated/composition-map.json` + `ui/src/lib/composition-map.gen.ts`. Route/service ownership questions ("who owns /settings?") are answered from the composition map — see `docs/agents/composition-map.md`; never by grepping `node_modules`.',
    "",
    "```bash",
    "bos types gen                     # development mode (local + remote sources)",
    "bos types gen --env production    # production mode (remote sources only)",
    "bos types gen --dry-run           # preview without writing files",
    "```",
  ].join("\n"),
  dbStudio: [
    "Requires the `DATABASE_URL` secret to be set on the target plugin. Uses the plugin's drizzle.config.ts for schema discovery.",
    "",
    "```bash",
    "bos db studio             # open Drizzle Studio for the API database",
    "bos db studio auth        # open for the auth plugin",
    "```",
  ].join("\n"),
};

const SKILL_TASKS_TAIL = [
  "## The tasks you will actually be given",
  "",
  '**"Regenerate the types."** `bos types gen` — or `pnpm run typecheck` (regenerates first). Never hand-edit `*.gen.ts` files.',
  "",
  '**"Which command deploys?"** `pnpm run deploy` (the full train, tiered by the authored config). Config-only republish is `bos publish`; one plugin is `bos plugin publish <key>`.',
  "",
  '**"What release am I on?"** `bos manifest` — the resolved release manifest and its source; `--check` adds the compat gate. `bos upgrade --check` is the manual drift alarm against the latest release.',
  "",
  '**"What is running right now?"** `bos ps` (processes), `bos status` (health/versions), `.bos/logs/dev-latest.log` (logs).',
  "",
  '**"Something is red."** `bos doctor` — session, slots, serving verdict, recent errors. `bos compose status` targets the live session first.',
].join("\n");

const skillFrontmatter = [
  "---",
  "name: cli-reference",
  "description: Quick reference for all bos CLI commands — flags, options, environment settings, and links to detailed guidance in related skills. Use when any bos command comes up or the user needs a CLI overview.",
  "metadata:",
  '  sources: "packages/everything-dev/src/contract.ts,packages/everything-dev/src/cli/flags.ts,packages/everything-dev/src/services/env-registry.ts"',
  "---",
  "",
  '> **Config form:** the authored config is `bos.app.ts` (canonical, preferred when both exist). A legacy `bos.config.json` is still supported for older children. Where this doc says `bos.config.json` for the *local authored file*, read "the authored config". The published artifact on FastKV keeps the key name `bos.config.json`.',
  "",
].join("\n");

const ENV_NOTE = [
  "Generated from [`services/env-registry.ts`](../../packages/everything-dev/src/services/env-registry.ts) — the same registry that renders `.env.example`'s operator block. App-level secrets (`*_DATABASE_URL`, `BETTER_AUTH_SECRET`, `CORS_ORIGIN`) are declared by the authored config and documented in `.env.example`, not here.",
].join("\n");

const skillBody = () =>
  renderCliReference({
    curatedNotes: CURATED_NOTES,
    sections: "loop",
    title: "CLI Command Reference",
    intro:
      "The `bos` commands, front door first — the loop commands, everything else under **Advanced** — is `bos --help`. Flags and defaults are generated from the option schemas; the deep dives are curated.",
  }).replace(/^<!--[^>]*-->\n\n/, "");

const targets: ReadonlyArray<readonly [path: string, content: () => string]> = [
  ["docs/cli.md", () => renderCliReference({ curatedNotes: CURATED_NOTES })],
  [
    "packages/everything-dev/skills/cli-reference/SKILL.md",
    () => `${skillFrontmatter}${skillBody()}\n${SKILL_TASKS_TAIL}\n`,
  ],
  ["docs/env-reference.md", () => renderEnvReference(ENV_NOTE)],
];

const check = process.argv.includes("--check");
if (!envRegistryGuard()) process.exit(1);
let dirty = 0;
for (const [relativePath, render] of targets) {
  const target = join(rootDir, relativePath);
  const next = render();
  if (!existsSync(target) || readFileSync(target, "utf-8") !== next) {
    if (check) {
      console.error(`Drift: ${relativePath} is stale. Run: pnpm run docs:gen`);
      dirty += 1;
      continue;
    }
    writeFileSync(target, next);
    console.log(`wrote ${relativePath}`);
  }
}
if (dirty > 0) process.exit(1);
