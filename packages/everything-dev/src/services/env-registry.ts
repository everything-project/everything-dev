interface EnvVarDoc {
  name: string;
  description: string;
  visibility: "operator" | "internal";
}

const entries = (
  rows: ReadonlyArray<readonly [name: string, description: string]>,
  visibility: EnvVarDoc["visibility"],
): EnvVarDoc[] => rows.map(([name, description]) => ({ name, description, visibility }));

const operatorRows: ReadonlyArray<readonly [string, string]> = [
  [
    "BOS_HOLD_ON_BACKEND_CHANGE",
    "1 holds a UI adoption when the published generation also moves a boot-frozen backend (api, auth, plugin backends), so UI and backends move as one unit. Default off.",
  ],
  [
    "BOS_RECONCILE_HELD_GENERATIONS",
    "1 lets the reconciler replace a held generation by terminating this instance — only with a supervisor that restarts it. Production only; default off.",
  ],
  [
    "BOS_SNAPSHOT_DIR",
    "Where the host writes its boot snapshot. Default: .bos/snapshot under the working directory.",
  ],
  [
    "BOS_LOG_LEVEL",
    "Console log level: error, warn (default), info or debug. The log file always gets everything; --log-level overrides this.",
  ],
  [
    "AUTH_ALLOW_PGLITE_DEFAULT",
    "1 lets auth bind the per-workspace PGlite data dir in a production-mode host (local dev). Generated child .env stamps it; deployed environments should set a postgres:// AUTH_DATABASE_URL instead.",
  ],
  [
    "BOS_CLIENT_IP_HEADER",
    "Header the host trusts for the client IP in rate-limit identity (e.g. CF-Connecting-IP) — must be set by your edge, never client-sent. Falls back to the auth config's ipAddress.ipAddressHeaders[0], then the socket address.",
  ],
  [
    "CSP_STRICT",
    'Set to "false" to serve with the strict production CSP in development too. Production is always strict.',
  ],
  [
    "RATE_LIMIT_WINDOW_MS",
    "Host rate-limit window in milliseconds (default 900000). The regression plane pins this lower to exercise 429s.",
  ],
  ["BODY_LIMIT_MAX", "Global /api/* request-body ceiling in bytes (default 10485760)."],
  [
    "BOS_IMAGE",
    "Runtime image reference for a self-deploy (ci.railway.service or an owned image). The deploy train builds and pins it; unset means a hosted config.",
  ],
  [
    "BOS_IMAGE_DIGEST",
    "Pins the runtime image digest for deploy and smoke, overriding BOS_IMAGE's tag.",
  ],
];

const internalRows: ReadonlyArray<readonly [string, string]> = [
  [
    "BOS_ACCOUNT",
    "This runtime's own NEAR account id, stamped by the runtime environments and read by auth-middleware trust decisions.",
  ],
  [
    "BOS_GATEWAY",
    "This runtime's own gateway domain, read alongside BOS_ACCOUNT by auth-middleware trust decisions.",
  ],
  ["BOS_TENANTS_TOKEN", "Bearer token the tenants plane requires for tenant-management calls."],
  [
    "BOS_ALLOW_SCHEMA_AHEAD",
    "1 lets boot migrations run against committed rows the running code does not know yet — the regression env's deliberate escape hatch; fail loud by default.",
  ],
  [
    "BOS_BOOT_SNAPSHOT",
    "Points `bos start` at a recorded boot snapshot instead of materializing one.",
  ],
  [
    "BOS_SNAPSHOT_WATCH_INTERVAL_MS",
    "Snapshot watch tick interval in milliseconds; 0 disables the watch. `bos start` stamps 0 when the session owns no watch.",
  ],
  ["BOS_DEV_ALT_SCREEN", "1 opts a `bos dev` session into alt-screen rendering."],
  [
    "BOS_DEV_HOST_PATHS",
    "1 mounts host source paths into dev units instead of built dists (development sessions only).",
  ],
  [
    "BOS_DEV_SSR_INTENT",
    "Supervisor-owned SSR intent stamped into the ui unit's env (1 renders through SSR, 0 opts out).",
  ],
  ["BOS_DEV_ERROR_INGEST", "Supervisor-owned toggle for the dev browser-error feed ingest."],
  ["BOS_FORCE_BUILD", "1 forces workspace builds past the staleness checks."],
  ["BOS_FULL_UPLOAD", "1 re-uploads every bundle on publish instead of changed-only."],
  ["BOS_UPLOAD_CONCURRENCY", "Parallel bundle uploads during publish (default 4)."],
  ["BOS_MAX_BUNDLE_UPLOAD_BYTES", "Bundle upload size ceiling in bytes (default 64 MiB)."],
  [
    "BOS_MAP_FETCH_TIMEOUT_MS",
    "Composition-map remote fetch timeout in milliseconds (default 15000).",
  ],
  ["BOS_NO_BANNER", "Suppresses the CLI banner (also suppressed for --json and non-TTY output)."],
  ["BOS_VERBOSE", "Verbose CLI output; `bos dev --verbose` sets this for the session."],
  ["BOS_NO_WATCH", "1 runs the ui unit from built output without the watcher."],
  ["BOS_PRINT_DEPLOY_KEY", "1 prints the deploy key on non-TTY output instead of suppressing it."],
  [
    "BOS_PROCESS_REGISTRY_DIR",
    "Overrides the pid-registry directory (default ~/.cache/everything-dev).",
  ],
  ["BOS_NO_PERSIST_PORTS", "1 keeps test-spawned stacks from persisting port allocations."],
  ["BOS_TEST", "1 marks test-run stacks; port persistence and dev-only side effects stay off."],
  [
    "BOS_NEAR_PRIVATE_KEY",
    "NEAR signer key (NEAR_PRIVATE_KEY is preferred; this name is the legacy read).",
  ],
  ["BOS_HOST_STATE_DIR", "Overrides the directory the host keeps its state in."],
  [
    "BOS_STORAGE_API_KEY",
    "The scoped deploy key — bundle upload to platform storage and the FastKV config publish. Minted once by `bos login`; CI signs with it.",
  ],
  [
    "BOS_STORAGE_ORIGIN",
    "Overrides the bundle-storage origin the deploy train uploads to and the host serves bundles from.",
  ],
  [
    "BOS_BUNDLE_CDN_ORIGIN",
    "Overrides the CDN origin baked into published config for bundle URLs.",
  ],
  ["BOS_BUILD_CACHE_REMOTE", "Points the workspace build cache at a remote store."],
  ["BOS_CLI_CLIENT_ID", "Client id the device-login flow presents to the login site."],
  ["BOS_CONFIG_ORDER", "Debug knob for config key merge order in resolution."],
  ["BOS_CONFORM_BOOT_TRACE", "Enables the dev boot-trace conformance recording."],
  ["BOS_DEV_SERVER", "Marks a process as the dev server child; build and serve paths key off it."],
  ["BOS_DEV_STATIC", "Dev-only override serving static slots from local paths."],
  ["BOS_ENV", "Overrides the environment a `bos start` boot resolves (production/staging)."],
  ["BOS_GIT_SHA", "Git sha stamped into the runtime image build."],
  [
    "BOS_HOSTING_SUBSTRATE",
    "Selects the hosting substrate for telemetry and stage contracts (fly/docker).",
  ],
  [
    "BOS_MAP_ALLOW_UNRESOLVED",
    "1 lets composition-map generation tolerate unresolvable remote manifests offline.",
  ],
  ["BOS_PARENT_PIPE", "IPC pipe the `every-plugin dev` watcher hands its child processes."],
  [
    "BOS_PUBLISH_CONFIRMATION_INTERVAL_MS",
    "Poll interval while waiting for a FastKV publish to be confirmed on-chain.",
  ],
  ["BOS_PUBLISH_CONFIRMATION_TIMEOUT_MS", "How long the publish confirmation wait gives up after."],
  ["BOS_PUBLISH_WAIT_BUDGET_MS", "Publish preflight budget for registry convergence."],
  ["BOS_PUBLISH_WAIT_INTERVAL_MS", "Publish preflight poll interval."],
  ["BOS_READINESS_DEADLINE_MS", "Dev-session unit readiness deadline in milliseconds."],
  ["BOS_REGISTRY", "Overrides the registry contract account a `bos start` boot resolves against."],
  ["BOS_RELEASE_PIN", "Overrides the release pin a child resolves its manifest from."],
  ["BOS_RUNTIME_CONFIG", "Passes the resolved runtime config snapshot into child processes."],
  ["BOS_SNAPSHOT_BOOT", "Marks a boot as snapshot-booted (boot from the recorded snapshot)."],
  [
    "BOS_UI_PORT",
    "Port handed to the ui unit (dev wiring; derived from the port block, ADR 0012).",
  ],
  [
    "BOS_UI_SSR_BUILD",
    "Supervisor-owned flag stamped into the ui unit's env controlling the SSR build.",
  ],
  [
    "BOS_ACCOUNT_QUERY_PARAM",
    "Query parameter name carrying a tenant account for tenant runtime resolution.",
  ],
];

export const bosEnvRegistry: EnvVarDoc[] = [
  ...entries(operatorRows, "operator"),
  ...entries(internalRows, "internal"),
];

export const renderEnvReference = (frameworkOwnedNote: string): string => {
  const lines = [
    "<!-- GENERATED by `pnpm run docs:gen` from `packages/everything-dev/src/services/env-registry.ts`. Do not edit; register the variable there instead. -->",
    "",
    "# Environment reference",
    "",
    frameworkOwnedNote,
    "",
    "## Operator flags",
    "",
    "Read from the environment, never from the authored config. Empty keeps the default — these are opt-in knobs, which is why `.env.example` lists them all empty.",
    "",
    "| Variable | Behavior |",
    "|---|---|",
    ...bosEnvRegistry
      .filter((entry) => entry.visibility === "operator")
      .map((entry) => `| \`${entry.name}\` | ${entry.description} |`),
    "",
    "## Internal flags",
    "",
    "Read by the CLI, the dev session, and the test planes. You should not need these; they are documented so a grep finds its answer.",
    "",
    "| Variable | Behavior |",
    "|---|---|",
    ...bosEnvRegistry
      .filter((entry) => entry.visibility === "internal")
      .map((entry) => `| \`${entry.name}\` | ${entry.description} |`),
    "",
  ];
  return lines.join("\n");
};

export const operatorFlagRows = (): ReadonlyArray<readonly [name: string, comment: string]> =>
  bosEnvRegistry
    .filter((entry) => entry.visibility === "operator")
    .map((entry) => [entry.name, entry.description] as const);
