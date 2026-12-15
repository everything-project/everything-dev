# Dev-experience research: process model, logging wire, TUI — 2026-12

Date: 2026-12-14 (external sources fetched the same day). **Research only** — no source,
test or config changed. Trigger: the maintainer goal "a clean wire from ui / api → host →
everything-dev runtime for all logs, and error logging"; #353 item 4 (logging
consolidation); plan 069's static slots making builders the default. Repo evidence is
`path:line` (paths relative to repo root). Every external claim links its first-party doc,
source file or spec. `pnpm exec intent list` exposes no doc-writing skill;
`everything-dev#dev-workflow` was loaded for vocabulary. After first mention, short names
(`boot.ts`, `session.ts`, `logs.ts`, `static-slots.ts`, `browser-errors.ts`) mean files in
`packages/everything-dev/src/services/dev/`; `dev-render.ts` is
`packages/everything-dev/src/cli/render/dev-render.ts`. Repo evidence was read at commit
`53945041` (branch `t3/cli-effect-rebuild`, the CLI rebuild — PR #1571); line numbers under
`packages/everything-dev/src/cli/` follow that tree, not `main`.

## Summary — the three questions

**Process management.** Every surveyed tool keeps three things apart that this repo
encodes in one descriptor key: *identity* (what the operator named — package, service,
role), *kind* (`serve` vs `watch` vs one-shot), and *policy* (readiness, restart, what
happens to dependents on failure). They name units after the operator's choice and give
each kind its own readiness rule. `builder:plugin:registry` does the reverse: the
structural prefix is the name. Adopt the vocabulary — kind + owner + policy as data on
`ServiceDescriptor` — and keep the in-house supervisor. ADR 0051 makes children artifact
servers whose serving moves inside the host, a relation no generic runner models.

**Logging.** Four independent structured precedents — Turborepo `--json`, pino,
OpenTelemetry's log data model, Next.js's browser→terminal forwarding — converge on one
record shape (time, ordered level, fixed source, body, attributes) and one rule: emit
events, render at the edge, threshold per sink. The repo already has the shape
(`LogEvent`) and the architecture (`createLogPipeline` with `file`/`display`/`export`
sinks). What is missing is that nothing routes the orchestrator's own `Effect.log*` and
`console.*` into it: no `Logger` layer is installed anywhere, so Effect's `defaultLogger`
prints beside the pipeline. The browser wire is the opposite case — it already exists end
to end (`/__bos/dev-errors` → `/composition-events` → `browser-errors.ts`) and needs
finishing, not building.

**TUI.** Tools that mix history with live status do one of three things, and never mix
two: (1) own the whole screen (Nx TUI, Turborepo TUI, today's alternate-screen session
view); (2) append-only history with a small live region bracketed around every foreign
write (Ink `<Static>` + `patchConsole`, Compose's pinned footer); (3) no live region at
all (Nx `static`/`summary`, clack's CI and accessible modes). Nx and clack fall back to
(3) when there is no TTY or in CI. The repo's session view is a correct (1). Its
bootstrap is an ungated mix: a clack spinner that owns the last terminal line while
unrouted `console.*` and `Effect.log*` write beside it.

## 0. Baseline — what the repo does today

| Seam | Path | Today |
|---|---|---|
| Static slots | `packages/everything-dev/src/services/dev/static-slots.ts` | `planStaticSlots` (:66) reshapes local backend slots into `every-plugin-static.mjs` servers (`toStaticServer` :136) plus sibling builders keyed `builder:<key>` (:175), `builder-ui:<key>` (:194, :233), `ui-static:<key>` (:210). `dev: { mode: "full" }` opts out (:111). `BOS_NO_WATCH=1` makes builders one-shot (:21, :76). Parent-side `BOS_DEV_STATIC` feeds only `requestedKeys` (:19, :71) → unmatched-key warnings (:250). |
| Descriptor | `packages/everything-dev/src/services/dev/service-descriptor.ts` | `ServiceDescriptor` carries `builder?` (:39), `oneshot?` (:42), `readinessPath`, `uiPort` (:36). Host env sets `BOS_DEV_ERROR_INGEST=1` for development (:143). |
| Boot | `packages/everything-dev/src/services/dev/boot.ts` | Applies slots (:337), then `plan.orchestrator.packages = [...services.keys()]` (:348) — every descriptor key becomes a unit and a display row. |
| Supervisor seam | `packages/everything-dev/src/services/boot/units.ts`, `process.ts` | `UnitSpec { name, phase: 1\|2, payload, readiness }` (`units.ts:20`). Children spawn `stdio: ["ignore", "pipe", "pipe"]`, `detached: true` (`process.ts:128`), signalled as a group (:186). |
| Session | `packages/everything-dev/src/services/dev/session.ts` | `MAX_UNIT_RESTARTS = 3`, backoff 1 s doubling (:553, :604); one-shot exit 0 is completion (:587); builder readiness is spawn-alive (:618); pipeline sinks (:250); backend adopt (:796, :821); browser feed (:804). |
| Pipeline | `packages/everything-dev/src/services/dev/logs.ts` | `LogEvent { timestamp, source, line, isError, level, category }` (:25); levels `error<warn<info<debug` (:34), default `warn` (:47); regex classification (:165, :178); `DbCollapser` (:280); emit order file → level gate → export/display (:328); `formatLogLine` → `[ts] [source] [OUT\|ERR]` (:395). |
| Renderer | `packages/everything-dev/src/cli/render/dev-render.ts` | `getDisplayName` uppercases the whole key (:141); only `plugin-ui:` companions merge (:150, :174); sections PLUGINS / SERVICES (:233); interactive = alternate screen, full repaint clipped to `rows - 1` (:484, :496, :561); non-interactive = append-only (:427); 12-line tail (:28). |
| Spinner | `packages/everything-dev/src/utils/timing.ts`, `cli/commands/dev.ts`, `cli/render/dev.ts` | `phaseSpinner` = clack spinner on a TTY (`timing.ts:34`), one line per phase otherwise (:41). Labels at `cli/commands/dev.ts:28`. `clearSpinnerStopLine` erases one line (`cli/render/dev.ts:65`). |
| CLI root | `packages/everything-dev/src/cli/main.ts` | `CliLive` provides CLI boot + platform-node layers only (:44). No `Logger` layer → Effect's `defaultLogger`. |
| Handlers | `packages/everything-dev/src/handlers/` | 16 `console.*` prints inside oRPC handlers — 8 of them in `dev.ts` (:16, :44). |
| Browser wire, host | `host/src/services/dev-error-ingest.ts`, `host/src/routes/dev-errors.ts`, `host/src/services/composition-events.ts`, `host/src/routes/composition-events.ts` | Inline client script (:7) → `POST /__bos/dev-errors` (zod, 404 when disabled, `dev-errors.ts:15`, :26) → 200-event ring buffer (`composition-events.ts:22`) → `GET /composition-events` SSE with `Last-Event-ID` replay (`routes/composition-events.ts:53`). |
| Browser wire, CLI | `packages/everything-dev/src/services/dev/browser-errors.ts` | SSE client with reconnect + heartbeat (:65); `formatBrowserErrorLine` → `[browser] <path>: <message> (xN)` (:17); ingested as `source: "dev"` (:213). |
| In-process host | `packages/everything-dev/src/services/boot/host-module.ts` | `patchConsole` replaces `console.log/error/warn/info` (:66); `warn` is downgraded to non-error (:105). |
| Log reader | `packages/everything-dev/src/services/ops.ts` | `bos logs --service` re-parses `formatLogLine` text with a regex (:73). |

**Debug at ERROR severity.** `services/dev/session.ts:191` and `services/dev/boot.ts:467`
emit `[DEBUG …]` through `Effect.logError`, gated on `DEBUG=1`.

**Counts** (ripgrep over `*.ts`/`*.tsx`, excluding `__tests__/`, `tests/`, `*.test.*`,
`*.spec.*`):

| Tree | `console.*` | `Effect.log*` | raw `process.std*.write` |
|---|---|---|---|
| `packages/everything-dev/src` | 783 (cli 632, services 104, handlers 16) | 64 | 15 |
| `host/src` | 7 | 44 | 0 |
| `api/src` | 0 | 4 | 0 |
| `packages/every-plugin/src` | 37 | 16 | 0 |
| `plugins/` | 18 | 15 | 0 |
| `packages/better-near-auth/src` | 31 | 0 | 0 |

#353's "441 console.* sites" is not reproducible with this method on today's tree; the
growth is almost entirely `cli/commands`, which is renderer output and legitimate under
"handlers return data, cli renders". No non-test source in these trees imports `Logger`
from `effect`.

**Where `Effect.log*` goes.** `Effect.logWarning` is `internal.logWithLevel("Warn")`
(`repos/effect/packages/effect/src/Effect.ts:15024`). With no logger in `CurrentLoggers`
the runtime uses `defaultLogger`, which writes
``[${time}] ${LEVEL} (#${fiber.id}):`` via `console.log`/`console.error`
(`repos/effect/packages/effect/src/internal/effect.ts:6984`).

## 1. Process management for multi-package dev stacks

### 1.1 What each tool does

| Tool | Naming | Long-running vs one-shot | Selection | Failure and restart | Output |
|---|---|---|---|---|---|
| Turborepo | prefix `<package>:<task>`, id `<package>#<task>` | `"persistent": true` — cannot be depended on; `"interruptible": true` lets `turbo watch` restart it; `with` co-schedules | `--filter` (package, directory, git range, `tag:`), `--affected`, `--only` | `--continue=never` (default: cancel all) / `dependencies-successful` / `always`; exits with the highest exit code | `--log-order stream\|grouped\|auto`, `--log-prefix task\|none\|auto`, `--output-logs full\|hash-only\|new-only\|errors-only\|none`, `--json`, `--log-file` |
| Nx | prefix = project name | `"continuous": true` (Nx 21+) | `--projects`, `--exclude`, `--parallel` (default 3) | failed dependency → dependents skipped; `--nxBail` | eight `--outputStyle` values; TUI; per-task output file |
| process-compose | author-named processes; replicas `name-N` | `is_daemon`, scheduled, foreground | `up name…` (+ dependencies), `--no-deps`; `disabled: true` stays listed and startable | `availability.restart` `on_failure` / `exit_on_failure` / `always` / `no`; SIGTERM to the group → 10 s → SIGKILL | TUI by default; per-process or unified log file; JSON lines by default; rotation |
| overmind | Procfile role names | all long-running | `-l`, `-x`, formation `-m` | any death stops all unless `-c` (can die) or `-r` (auto-restart) | colorized names; timestamps off by default |
| Honcho | Procfile types, instances `web.1` | all long-running | `honcho start web worker` | not verified | `16:14:49 web.1 \| …`; `--no-prefix`, `--no-colour` |
| Docker Compose | service names; containers `web-1` | `restart: no` / `always` / `on-failure[:n]` / `unless-stopped` | `up [SERVICE…]`, `--no-deps`, per-service `attach: false` | `--abort-on-container-exit`, `--abort-on-container-failure`, `--exit-code-from` | aggregates like `logs --follow`; `--attach` / `--no-attach`; `--menu`; `logs [SERVICE…]` |

Sources: [turbo run](https://turborepo.dev/docs/reference/run),
[turbo watch](https://turborepo.dev/docs/reference/watch),
[turbo `visitor/mod.rs`](https://github.com/vercel/turborepo/blob/859c629b/crates/turborepo-lib/src/task_graph/visitor/mod.rs),
[Nx commands](https://nx.dev/docs/reference/nx-commands),
[Nx project configuration](https://nx.dev/docs/reference/project-configuration),
[process-compose README](https://github.com/F1bonacc1/process-compose),
[Processes Lifetime](https://f1bonacc1.github.io/process-compose/launcher/),
[overmind README](https://github.com/DarthSim/overmind),
[Honcho docs](https://honcho.readthedocs.io/en/stable/using_procfiles.html),
[`docker compose up`](https://docs.docker.com/reference/cli/docker/compose/up/),
[Compose services](https://docs.docker.com/reference/compose-file/services/),
[startup order](https://docs.docker.com/compose/how-tos/startup-order/).

### 1.2 Naming: watcher vs server

- **Turborepo** names by the operator's package plus the task: `fn prefix()` returns
  `"{package}:{task}"` (`visitor/mod.rs`). It has no separate watcher kind — anything
  that doesn't exit is a `persistent` task — so a watcher and a server differ only by
  task name.
- **Nx** prefixes with the project alone; the task appears in the header line. `Nx 21+`
  adds `"continuous": true` to say "never exits" without renaming anything.
- **Procfile tools** (overmind, Honcho, process-compose) use author-chosen role names —
  overmind's README example is `web`, `worker`, `assets: gulp watch`. The watcher is
  just another role.
- **Compose** names services; the container carries an instance suffix (`web-1`).
- The cross-tool convention: **identity is the thing the operator chose; kind is
  metadata; the instance/index is a suffix.** This repo inverts it for builders:
  `getDisplayName` (`dev-render.ts:141`) upper-cases the full descriptor key, so
  `builder:plugin:registry` renders as `BUILDER:PLUGIN:REGISTRY`.

### 1.3 Selective startup

- **Turborepo** — `--filter` selects a set; `--only` drops dependencies; `package#task`
  selects one task. `--continue=always` is what a dev stack that tolerates a dead sibling
  needs; `dependencies-successful` names the stricter option.
- **process-compose** — `process-compose up process1 process3` runs the named processes
  *and their dependencies*; `--no-deps` drops them. `disabled: true` keeps a process
  visible and startable on demand.
- **Compose** separates *what runs* from *what is shown*: `--attach` / `--no-attach`
  and the per-service `attach: false` attribute ("Compose does not collect service logs,
  until you explicitly request it to") mute output without changing the running set.
- **overmind** — `-l web,sidekiq` to run only those, `-x` to exclude; `-x` wins.
- The repo's only selection knob is authored (`dev: { mode: "full" }`); the parent-side
  `BOS_DEV_STATIC` filter produces warnings and nothing else (`static-slots.ts:71`,
  `boot.ts:342`).

### 1.4 Supervision and restart

- **Exit semantics as data.** process-compose treats only `0` as success by default,
  documents signal exits as `128 + signal`, and offers `success_exit_codes` so a clean
  `SIGINT` is not a failure. The repo already special-cases this for one-shots
  (`session.ts:587`) and classifies clean-signal exits as info (`logs.ts:176`, `:241`).
- **Restart policy as data.** `availability.restart` with `backoff_seconds` and
  `max_restarts`; Compose `restart: on-failure:3`. The repo hard-codes the equivalent in
  `session.ts:553` (`MAX_UNIT_RESTARTS = 3`, 1 s × 2^(attempt−1), no jitter — ADR 0048 §3
  says "exponential ×3, jittered"; the jitter is not in the code).
- **Liveness for daemons.** process-compose separates `readiness_probe` (may restart)
  from `liveness_probe` (for `is_daemon` processes) and models both on Kubernetes. The
  repo's builders are this daemon shape: ready at spawn, never "done".
- **Readiness is a spectrum in Nx.** `readyWhen` accepts `url` (HTTP 200–403), `port`,
  `command`, `logMatches` or `signal`; `waitFor: "ready"` on the dependent; a missed
  timeout fails the task and skips dependents. Compose: `service_started`,
  `service_healthy`, `service_completed_successfully`, and the explicit warning that
  "Compose does not wait until a container is 'ready', only until it's running".

### 1.5 Fit against ADR 0051

`docs/adr/0051-dev-plugin-adopt.md`: "the child process is only the artifact server;
host-mediated traffic … executes the plugin module the HOST loaded, so restarting
children can never move serving." Two adopters cooperate: the supervisor plane replaces
the child on a stable dist generation (`session.ts:821`), and the host plane reloads the
plugin in-process (`host/src/services/dev-plugin-adopt.ts`).

That relation — a *watcher* produces, the *host* adopts, an *artifact server* is
replaced, and no process exits — is outside every surveyed model. `turbo watch` re-runs the
tasks whose inputs changed (and restarts `interruptible` ones); the sources read show Nx
simply not waiting on a `continuous` task, never restarting one; process-compose's File
Watching "restart a process when its files change" restarts the changed process. None
express "process A's output moves process B's serving state." So the patterns to borrow
are vocabulary and UX; the supervisor stays bespoke (ADR 0048 §5's unit seam).

## 2. Logging architecture for a process tree + browser plane

### 2.1 How the tools demux and prefix child output

- **Nx** forks with `stdio: ['inherit', 'pipe', 'pipe', 'ipc']` and wraps the child in
  `NodeChildProcessWithNonDirectOutput`: stdout → `logClearLineToPrefixTransformer` →
  `addPrefixTransformer` → `process.stdout`; stderr gets the same prefix, unbolded
  ([node-child-process.ts](https://github.com/nrwl/nx/blob/master/packages/nx/src/tasks-runner/running-tasks/node-child-process.ts),
  [forked-process-task-runner.ts](https://github.com/nrwl/nx/blob/master/packages/nx/src/tasks-runner/forked-process-task-runner.ts)).
  The clear-line transform exists because package managers emit `\x1b[2K\x1b[1G` and erase
  the prefix ([#15586](https://github.com/nrwl/nx/issues/15586)). On exit the full output
  is written to a per-task file that `--output-style=summary` points at
  ([task-orchestrator.ts](https://github.com/nrwl/nx/blob/master/packages/nx/src/tasks-runner/task-orchestrator.ts)).
- **Turborepo** routes everything through a `LogSink` trait: `emit(&LogEvent)` for turbo's
  own messages, `task_output(task, channel, bytes)` for raw child bytes,
  `register_task(task, prefix)`, `begin_task_group` / `end_task_group`, `flush`
  ([`turborepo-log/src/sink.rs`](https://github.com/vercel/turborepo/blob/859c629b/crates/turborepo-log/src/sink.rs)).
  Prefixes are sink-owned ("the sink appends `": "`"; [#12343](https://github.com/vercel/turborepo/pull/12343)).
  In grouped mode "all output for a task is buffered and flushed atomically on task
  completion". The terminal sink has three modes — Active (Info→stdout, Warn/Error→stderr),
  StderrOnly, Disabled for TUI — "so the TUI doesn't get corrupted by rogue output"
  ([#12315](https://github.com/vercel/turborepo/pull/12315)).
- **Vite** does not demux; it is the child. `createLogger(level, { prefix = '[vite]',
  allowClearScreen, customLogger, console })` is an injectable logger, clears the screen
  only when `process.stdout.isTTY && !process.env.CI`, collapses consecutive identical
  messages as `(x${sameCount + 1})` and offers `warnOnce`
  ([logger.ts](https://github.com/vitejs/vite/blob/main/packages/vite/src/node/logger.ts)).
- **Vitest** intercepts child `console.*` in the main process with provenance:
  `onConsoleLog(log, type: 'stdout' | 'stderr', entity)` returns `false` to drop a line
  ([docs](https://vitest.dev/config/onconsolelog)). `silent: 'passed-only'` withholds a
  test's logs until it fails ([docs](https://vitest.dev/config/silent)). Its `Logger`
  owns a private `Console` instance and defers screen clears until the next write
  ([logger.ts](https://github.com/vitest-dev/vitest/blob/main/packages/vitest/src/node/logger.ts)).
- **This repo** already has the single demux point the others build: children are piped
  (`process.ts:128`), line-split, and fed to `callbacks.onLog` → `pipeline.ingest`
  (`session.ts:433`). `renderLogLine` is the sink-owned prefix (`dev-render.ts:271`).

### 2.2 One wire format

| Source | Record |
|---|---|
| Turborepo `--json` | `{"timestamp": ms, "source": "<package>#<task>" \| "turbo", "level": "stdout"\|"stderr" \| "info"\|"warn"\|"error", "text": "…"}` — ANSI stripped; "Disables the TUI and forces stream mode" |
| pino | `{"level": 30, "time": ms, "pid", "hostname", "msg"}` plus child bindings |
| OpenTelemetry LogRecord | `Timestamp`, `ObservedTimestamp`, `TraceId`, `SpanId`, `TraceFlags`, `SeverityText`, `SeverityNumber`, `Body`, `Resource`, `InstrumentationScope`, `Attributes`, `EventName` |
| Next.js `ServerLogEntry` | `kind: console { method }` / `any-logged-error` / `formatted-error`; args are serialized data or `{ prefix, stack }` |
| This repo `LogEvent` | `timestamp`, `source`, `line`, `isError`, `level`, `category` |

([turbo run](https://turborepo.dev/docs/reference/run), [pino README](https://github.com/pinojs/pino#readme),
[OTel logs data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/),
[Next.js `receive-logs.ts`](https://github.com/vercel/next.js/blob/canary/packages/next/src/server/dev/browser-logs/receive-logs.ts).)
The mapping is direct: `source` is OTel's `Resource` ("fixed for a particular source"),
`category` is `EventName` or an attribute, `level` is `SeverityNumber`. Turborepo's field
names are the closest existing namesake for `LogEvent`.

### 2.3 Levels

- **OpenTelemetry** — `SeverityNumber` 1–4 TRACE, 5–8 DEBUG, 9–12 INFO, 13–16 WARN,
  17–20 ERROR, 21–24 FATAL; 0 is unspecified; "SeverityNumber of ERROR (numeric 17) or
  higher … is an indication that the log record represents an erroneous situation";
  comparisons use the number; sources without a level "MAY omit" it and consumers "may
  interpret" missing as INFO.
- **pino** — trace 10, debug 20, info 30, warn 40, error 50, fatal 60, silent Infinity;
  the configured level is a minimum ([api.md](https://github.com/pinojs/pino/blob/main/docs/api.md)).
- **Effect** — `logTrace/Debug/Info/Warning/Error/Fatal` are `logWithLevel(level)`
  (`Effect.ts:14941`). Default output is the level in upper case plus fiber id.
- **Next.js** — `error: 0, warn: 1, verbose: 2`; every console method maps to a level and
  `assert` maps to `error` (`receive-logs.ts`).
- **This repo** — `error<warn<info<debug` (`logs.ts:34`), default `warn`. Because child
  stdout is unstructured text, the level is *inferred* by regex (`WARN_RE`, `DEBUG_RE`,
  `BUILD_DIAGNOSTIC_RE`, `EXIT_LINE_RE`, `logs.ts:165`–`:174`). Inference is sanctioned by
  the OTel rule for level-less sources, but it is the reason levels "mean something" only
  for session-authored lines.

### 2.4 Where `Effect.log*` belongs, and where `console` does

- Effect's contract: handlers and services emit **events** through `Effect.log*`; the
  composition root decides the rendering by providing `Logger.layer([logger], {
  mergeWithExisting })`, which sets `CurrentLoggers` (`Logger.ts:1056`). A custom logger
  is a function of `{ message, logLevel, cause, fiber, date }` (`Logger.make`, `:482`);
  `Logger.withConsoleError` / `withLeveledConsole` (`:314`, `:369`) and `Logger.toFile`
  (`:1145`, batched, flushed when the scope closes) are the built-in sinks.
- pino anticipates this exact host: "When something, e.g a process manager, has
  monkey-patched `process.stdout.write` … `process.stdout` is used"
  ([api.md](https://github.com/pinojs/pino/blob/main/docs/api.md)).
- Vite's `customLogger` is the same seam from the child's side: the *child* exposes a
  logger slot; the *host* fills it.
- Applied here: `console.*` belongs in exactly two places — the logger adapter and the
  final renderer. `Effect.log*` is the API for everything between. Today the rule is
  inverted: 16 handler-side prints across `handlers/` (8 in `dev.ts`), a `console.log`
  inside a service (`boot.ts:231`), debug text at error level (`session.ts:191`,
  `boot.ts:467`), and an export path that formats a line and then logs it through `defaultLogger`, which wraps
  it again (`session.ts:412`).

### 2.5 Browser errors → host → terminal: the Next.js precedent

Next.js ships this as `logging.browserToTerminal`, added in v16.2.0 and "moved from
`experimental.browserDebugInfoInTerminal`" (v15.4.0), the option that "forwards console
output and runtime errors originating in the browser to the dev server terminal"
([logging](https://nextjs.org/docs/app/api-reference/config/next-config-js/logging),
[v15 reference](https://nextjs.org/docs/15/app/api-reference/config/next-config-js/browserDebugInfoInTerminal)).
`'warn'` — "Forward only warnings and errors, by default"; `true` — "Forward all console
output (log, info, warn, error)"; "browser logs include source location information
(file path and line number) by default" and print as
`[browser] Hello World (app/page.tsx:8:17)`.
Server side, `receive-logs.ts` builds one `terminal` and one plain `fileLog` rendering
from the same entry, source-maps the stack, bounds serialization (`maximumDepth: 5,
maximumBreadth: 100`) and falls back to message-only when mapping fails.

The repo's prototype already covers the same path:

| Step | Repo | Next.js |
|---|---|---|
| Capture | `CLIENT_SCRIPT`: `error`, `unhandledrejection`, `console.error`; 1 s debounce; 2048-char truncation (`dev-error-ingest.ts:7`) | console methods + error events; depth/breadth limits |
| Transport | `POST /__bos/dev-errors` (zod) | dev-server channel (the hot-reloader files in [#88857](https://github.com/vercel/next.js/pull/88857)) |
| Fan-out | `recordDevError` → ring buffer (200) → SSE with replay | direct terminal write |
| Terminal | `[browser] <path>: <message> (xN)` | `[browser] <message> (<file:line>)` |
| File | same line through the pipeline's file sink | `fileLogger.logBrowser(method, message)`, no color |

The script is injected on both document paths — the SSR stream
(`host/src/services/ssr-render.ts:269`) and the shell HTML (`host/src/routes/html.ts:76`)
— so the gap is not coverage of the capture. It is what the wire carries:

Gaps against the precedent and the maintainer's goal:

1. Browser events are ingested as `source: "dev"` (`browser-errors.ts:213`), so file and
   display cannot separate them from orchestrator lines, and `bos logs --service browser`
   cannot select them.
2. The browser `stack` is validated and stored (`dev-errors.ts:18`,
   `composition-events.ts:8`) but dropped by `formatBrowserErrorLine` (`:17`).
3. `console.warn` is not captured; the default level gate is `warn`, so the wire shows
   only what the client chooses to call an error.
4. The feed attaches only when the host slot is `source === "local"`
   (`browser-errors.ts:206`), although the POST route is plain HTTP and would serve a
   remote-host session too.
5. The browser side batches per message key for one second and then sends one report
   (`dev-error-ingest.ts:21`), so the wire delivers a count, not a sequence — the file
   cannot show when each occurrence happened.

### 2.6 pino's transport model

pino's logger emits NDJSON on the main thread; a transport is a module whose default
export returns a stream, run in a **worker thread** via `pino.transport` ("The transport
code will be executed in a separate worker thread"). With `targets`, `logger.level` is
the first gate and each `targets[i].level` the second (default `info`); `dedupe` sends
each record to one target. Startup is asynchronous: "calling `process.exit()` before the
transport starts will cause logs to not be delivered"; `close()` must flush "Otherwise,
log lines will be lost"
([transports.md](https://github.com/pinojs/pino/blob/main/docs/transports.md)). Buffered
mode drops the one-to-one relation between calls and writes
([asynchronous.md](https://github.com/pinojs/pino/blob/main/docs/asynchronous.md)).

The repo's pipeline already has the shape: file sink before the level gate (`logs.ts:336`,
the pino "lowest level" rule), a serialized append chain, and a bounded `drain()` on
teardown (`session.ts:394`).

### 2.7 GitHub Actions log grouping

Workflow commands are line-oriented markers sent over stdout: `::group::{title}` …
`::endgroup::` create "an expandable group in the log"; `::debug::` shows only with
`ACTIONS_STEP_DEBUG`; `::warning` / `::notice` / `::error file=,line=::` become
annotations; `::add-mask::`; `::stop-commands::{token}::{token}::` escapes literal
output ([docs](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/workflow-commands-for-github-actions)).

Both build tools adapt to it. Turborepo detects `GITHUB_ACTIONS`, switches to grouped
order, drops prefixes and redirects stderr to stdout "so as not to have out-of-order log
lines" ([`opts.rs`](https://github.com/vercel/turborepo/blob/859c629b/crates/turborepo-lib/src/opts.rs));
its display label "always includes the task name for CI group markers, even when
log_prefix is None" (`visitor/mod.rs`). Nx notes that "streamed output interleaves
between tasks and so cannot be wrapped in collapsible log groups"
([`run-command.ts`](https://github.com/nrwl/nx/blob/master/packages/nx/src/tasks-runner/run-command.ts)).

## 3. TUI patterns for static history + live status

### 3.1 Ink: static above, dynamic below

"`<Static>` component permanently renders its output above everything else … things that
don't change after they're rendered." "It only renders new items in the `items` prop and
ignores items that were previously rendered." Ink's answer to foreign writes is
`patchConsole` (default `true`): "Ink intercepts their output, clears the main output,
renders output from the console method, and then rerenders the main output again. That
way, both are visible and don't overlap each other."
`alternateScreen` renders "on a separate screen" and warns: "The terminal's scrollback
buffer is not available while in the alternate screen"
([Ink README](https://github.com/vadimdemedes/ink#static)).

### 3.2 clack: the spinner owns the last line

On a TTY each frame calls `clearPrevMessage()` (cursor up, column 0, erase down) and
writes the new frame **without a trailing newline** — the spinner owns the terminal's
current line. It registers `SIGINT`/`SIGTERM`/`exit`/`unhandledRejection` hooks so the
line is cleaned up on exit. It has two append-only modes: `isCI` prints only when the
message changes and leaves prior lines; "accessible" mode prints the message once and a
`still working` heartbeat every 30 s. The returned interface is `start/stop/cancel/
error/message/clear` — no pause/resume for a foreign writer
([spinner.ts](https://github.com/bombshell-dev/clack/blob/main/packages/prompts/src/spinner.ts),
fetched from `main`; the repo pins `@clack/prompts ^0.10.1`, `packages/everything-dev/package.json:480`).

That is the mechanism behind the reported corruption: `phaseSpinner` runs the TTY spinner
(`timing.ts:35`) while `Effect.logWarning` (`boot.ts:279`, `:343`, `:404`) and
`console.log` (`boot.ts:231`, `handlers/dev.ts`) write to the same line through
`defaultLogger`. Children cannot cause it — they are piped — only the orchestrator can.

### 3.3 One line rewritten in place, or none

- **Compose `--menu`** keeps a footer on the last terminal row: `saveCursor()` → jump to
  the bottom row → clear line → print the menu → `restoreCursor()`. Log batches are
  bracketed around it — `Decorate` sets `Before: clearNavigationMenu, After:
  PrintKeyboardInfo` ([`shortcut.go` v5.8.1](https://github.com/docker/compose/blob/v5.8.1/cmd/formatter/shortcut.go)).
  Everything else scrolls normally.
- **process-compose TUI** is a split view: process table plus the *selected* process's
  logs, with `F8`/`F4` toggling half/full screen, `F5` follow, `F6` wrap, a 1000-line
  buffer ("too large buffer will put more penalty on your CPU"), and per-process silence /
  activity indicators. Disable with `-t=false` or `PC_DISABLE_TUI=1`
  ([TUI](https://f1bonacc1.github.io/process-compose/tui/)).
- **overmind / Honcho** have no live region at all: prefixed, append-only lines.
- **Nx** gates its rewriting styles on the environment: `shouldUseDynamicLifeCycle`
  returns false when `!process.stdout.isTTY` or in CI; `static` — "no previous content is
  rewritten or modified"; `summary` prints "one line per failing task, naming the file on disk that
  holds its full output" and "is the default when Nx detects it is being driven by an AI
  agent" ([commands](https://nx.dev/docs/reference/nx-commands)). A feature request on
  the same repo complains that dynamic styles "rely heavily on ANSI escape sequences to
  overwrite console lines. For an AI Agent reading a raw `stdout` text stream, these
  escape characters cause severe context pollution"
  ([#35144](https://github.com/nrwl/nx/discussions/35144)).
- **The terminal primitives** are standard: `CSI ? 1049 h/l` save the cursor and switch
  to the alternate screen "clearing it first"; `CSI ? 25 l/h` hide/show the cursor;
  `CSI Ps;Ps H` position; `CSI Ps K` erase in line; `CSI Ps J` erase below; `CSI Ps L/M`
  insert/delete lines ([XTerm Control Sequences](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html));
  Node wraps them as `readline.cursorTo`, `clearLine`, `clearScreenDown`, `moveCursor`
  ([docs](https://nodejs.org/api/readline.html)).

### 3.4 The three honest structures

| Structure | Used by | Scrollback | Cost | Fails when |
|---|---|---|---|---|
| Own the screen | this repo's session view, Turborepo TUI (both alternate screen), Nx TUI, process-compose TUI | lost where the alternate screen is used | full repaint per event; must re-emit everything the user should keep | content exceeds the viewport; teardown output is not replayed |
| Live region bracketed around writes | Ink, Compose footer, Vitest deferred clear | kept | cursor bookkeeping on every foreign write | a writer bypasses the bracket |
| Static lines only | Nx `static`/`summary`, clack CI + accessible, this repo's non-interactive path | kept | none | never — but no live status |

The repo's session view is structure 1 and pays both listed costs: `repaint()` keeps
`lines.slice(0, viewportRows() - 1)` (`dev-render.ts:497`), so once the PLUGINS section
overflows a small terminal the SERVICES rows and the log tail silently disappear; and the
alternate screen is torn down on unmount (`:561`) with the session log reprinted only if
the operator pressed `l` (`session.ts:401`). Turborepo's TUI is the same structure — its
run command emits the prelude early so it "survives TUI alternate-screen"
([`commands/run.rs`](https://github.com/vercel/turborepo/blob/859c629bc401f239ac7980a132746ca90478e17c/crates/turborepo-lib/src/commands/run.rs)).

### 3.5 Naming process groups in dev tools

Turborepo groups by package (`<package>:<task>`), Nx by project, Compose by service,
Procfile tools by role. Next.js names the **plane**: `[browser]` versus `[server]`. The
repo names sections by source kind (PLUGINS, SERVICES) but names *rows* by descriptor key,
so a plugin's watcher and UI builder appear as unrelated top-level rows.

## Recommendations mapped to this repo

Recommendations only; nothing here is implemented.

### A. Process model

1. **Make kind and owner explicit on `ServiceDescriptor`.** Add `kind: "serve" | "watch" |
   "oneshot" | "probe"` and `owner` (the plugin or app id) beside the existing `builder`
   and `oneshot` flags (`service-descriptor.ts:39`). `builderSiblings`
   (`static-slots.ts:157`) sets them instead of relying on key prefixes. Keep the key
   strings for registry and log continuity. *Precedent:* Nx `continuous`, Turborepo
   `persistent`, process-compose `is_daemon`.
2. **Readiness per kind, as data.** `serve` → HTTP probe (unchanged, ADR 0048 §4);
   `oneshot` → exit 0 (unchanged); `watch` → spawn-alive **plus a displayed build state**
   (`building` / `ok` / `failed`) derived from already-classified events
   (`BUILD_DIAGNOSTIC_RE`, the `compiled …` lifecycle patterns in `logs.ts:204`). Today a
   builder with a config error shows `running` while red lines scroll in the tail
   (`awaitUnitReady`, `session.ts:618`). Display-only — never boot-blocking.
3. **Policy as data, and reconcile with ADR 0048.** Lift `MAX_UNIT_RESTARTS`,
   `restartBackoffMs` and the schedule into the descriptor or session options
   (`session.ts:553`) and either add the jitter ADR 0048 §3 promises or amend the ADR.
   Name the failure policy: dev tolerates a failed unit without cancelling its siblings
   (`session.ts:749`, ADR 0048 §3's tolerant policy) — `--continue=always` plus a
   per-unit restart budget.
4. **Two selection axes.** *What runs*: a positive filter in the spirit of
   `process-compose up <names>` / `turbo --filter … --only`, with dependents implied and
   `--no-deps` to strip them. *What is shown*: Compose's `attach: false` / `--no-attach`
   per key, so builders can be muted without changing the running set. Retire the
   parent-side `BOS_DEV_STATIC` reader (`static-slots.ts:19`) — but **not** the child-side
   `BOS_DEV_STATIC=1` env, which is load-bearing (`static-slots.ts:154`, `boot.ts:357`).
5. **A machine-readable unit plan.** `--dry=json` in Turborepo lists id, command and
   dependencies. A `--json` plan (unit, kind, owner, command, port, readiness) from the
   same data `plan.orchestrator.packages` already holds (`boot.ts:348`) gives agents what
   the TUI gives humans. The composition map is the in-repo precedent.
6. **Keep the supervisor in-house.** No Procfile or task-graph runner models ADR 0051's
   producer/consumer adoption. Borrow the vocabulary; leave `Supervisor` and the two
   adopt loops alone.

### B. Logging wire

1. **Promote `LogEvent` to the one wire.** Extend it with `kind: "unit" | "bos" | "host" |
   "browser"`, optional `stack` and `url`, and keep `source`, `level`, `category`
   (`logs.ts:25`). Field names already sit between Turborepo's `--json` and OTel; no
   rename is needed to map.
2. **Write NDJSON, format on read.** Persist events as one JSON object per line and let
   one module own `formatEvent(event, { surface: "terminal" | "file" | "ci" })`. This
   removes the regex re-parse in `ops.ts:73`, gives #353 its "one log-line-format
   module", and matches Next.js's two renderings of one entry. The text layout can stay
   the terminal/file rendering.
3. **Install a `Logger` layer at the CLI root.** Add `Logger.layer([Logger.make(...)])`
   to `CliLive` (`main.ts:44`) and to the host and plugin-runtime roots, with the logger
   handing events to the pipeline (or a bootstrap buffer that flushes into the session's
   `export` sink). `Effect.log*` then becomes level-gated and filed like every other
   event. Replace the two `Effect.logError("[DEBUG …]")` sites with `Effect.logDebug`
   (`session.ts:191`, `boot.ts:467`).
4. **Retire `patchConsole` as an API, keep it as a boundary.** The in-process host's
   console patch (`host-module.ts:66`) should capture third-party output only; first-party
   code uses the logger layer. At minimum stop downgrading `console.warn` to non-error
   (`:105`).
5. **Handlers return notices; the command renders.** Move the handler-side prints (16
   across `handlers/`, 8 in `dev.ts`) and the `boot.ts:231` notice into the handlers'
   returned data and print them in `runDev` after `devSpinner.stop()`
   (`cli/commands/dev.ts:59`) — the
   #353 rule, and the same moment clack's own `stop()` reclaims the line.
6. **Finish the browser wire** along the Next.js precedent: tag `source: "browser"`
   instead of `"dev"` (`browser-errors.ts:213`); carry `stack`, `source` kind and `url`
   into the event; capture `console.warn` in `CLIENT_SCRIPT` (`dev-error-ingest.ts:53`);
   allow the feed for remote-host sessions (`browser-errors.ts:206`); render the file
   copy without color. Keep `BOS_DEV_ERROR_INGEST` as the single switch.
7. **Adopt OTel's severity rules.** `error` only for erroneous situations (OTel: ≥ 17);
   make per-sink thresholds explicit the way pino's `targets[].level` are — file records
   everything (already true, `logs.ts:336`), display defaults to `warn`, export to the
   operator's `--log-level`.
8. **Generalize collapsing.** Replace the category-specific `DbCollapser`
   (`logs.ts:280`) with "collapse identical consecutive events per source within a
   window, annotate `(xN)`" — Vite's repeat collapse and `warnOnce`, and Vitest's
   `passed-only` idea for one-shot builders.
9. **CI markers.** When `GITHUB_ACTIONS` is set, emit `::group::<unit>` around each
   one-shot builder's first output and `::error file=,line=::` for build diagnostics, as
   Turborepo does. Outside CI emit nothing of the kind.
10. **Adopt pino's model, not pino.** A second logger would duplicate `LogPipeline`; the
    worker thread solves throughput this CLI does not lack. The two caveats worth
    keeping are pino's: flush before exit, and call `logger.drain()` on the force path
    (`force()` flushes the pipeline but never drains, `session.ts:295`).

### C. TUI

1. **Fix the bootstrap before the session view.** Either route bootstrap events through
   the pipeline and print them between phase changes (clack's CI/accessible pattern —
   one line per phase, which `phaseSpinner`'s non-TTY branch already does,
   `timing.ts:41`), or buffer them while the spinner is active and flush at
   `devSpinner.stop()`. Drop the spinner in favour of static phase lines when
   `--log-level info` is requested, so nothing is hidden behind a collapsing line.
2. **Default the session view to structure 2.** Append-only history plus one pinned status
   line bracketed around every write (Compose's footer). Scrollback survives, small
   terminals degrade to "status line + tail", and teardown loses nothing. Keep the
   alternate-screen view behind a flag. Gate both on `isTTY && !CI` as Vite, Nx and
   clack do; `isInteractiveSupported()` (`session.ts:145`) checks TTY only — a
   PTY-driven harness gets the alternate screen today.
3. **Rows for what the operator named; children as state.** One row per `host`, `api`,
   `auth`, `ui`, `<plugin>`; watcher and UI builder fold in as annotations (`watch ok
   3.2s · ui :3012`), which is what Turborepo's `<package>:<task>` and Compose's
   service/instance split express. `getDisplayName` (`dev-render.ts:141`) should strip
   the structural prefixes; `mergePluginUiRows` (`:174`) should fold `builder-ui:` the
   way it folds `plugin-ui:`, which also removes the duplicated `· ui :port` (the
   `builder-ui` descriptor carries `port: uiPort`, `static-slots.ts:239`, and renders it
   at `dev-render.ts:263`).
4. **An agent surface by construction.** Keep the non-interactive renderer append-only
   (it is), print the session log path in the footer next to `q quit · l logs`
   (`dev-render.ts:337`), and consider Nx's `summary` stance: counts plus the file
   path, full text only for failures.
5. **Exit hygiene.** On every exit path: unmount the view, flush the pipeline, drain the
   file, then `exit`. The precedents all restore the terminal before leaving: clack via
   `SIGINT`/`SIGTERM`/`exit` hooks, Vitest via the same three, Compose's `--menu` on
   Ctrl-C (clear the footer, show the cursor, then signal). `force()` (`session.ts:289`)
   restores the view and flushes but skips the drain.

## Tickets

Filed 2026-12-14, labelled `needs-triage`. Each ticket is one independently shippable
unit and cites the recommendation it executes; `Blocked by` lines live in the ticket
bodies. Suggested order within a cluster is top to bottom; the clusters are independent
except where a blocker crosses them.

| # | Ticket | Executes | Blocked by |
|---|---|---|---|
| [#1576](https://github.com/everything-project/everything-dev/issues/1576) | A `Logger` layer at the roots — `Effect.log*` joins the pipeline | B.3 | — |
| [#1577](https://github.com/everything-project/everything-dev/issues/1577) | One log wire — `LogEvent` as NDJSON, formatted on read | B.1, B.2, B.9 | — |
| [#1582](https://github.com/everything-project/everything-dev/issues/1582) | Bootstrap stops interleaving; handlers return notices | C.1, B.5 | #1576 |
| [#1578](https://github.com/everything-project/everything-dev/issues/1578) | Browser errors tagged `browser` — the wire's remaining gaps | B.6 | — |
| [#1583](https://github.com/everything-project/everything-dev/issues/1583) | Level accuracy — thresholds, severity, generic collapsing | B.4, B.7, B.8 | #1576, #1577 |
| [#1579](https://github.com/everything-project/everything-dev/issues/1579) | `ServiceDescriptor` carries `kind` and `owner` | A.1 | — |
| [#1580](https://github.com/everything-project/everything-dev/issues/1580) | Restart policy as data; reconcile ADR 0048's jitter | A.3 | — |
| [#1584](https://github.com/everything-project/everything-dev/issues/1584) | Builders show build state — readiness per kind | A.2 | #1579 |
| [#1585](https://github.com/everything-project/everything-dev/issues/1585) | Two selection axes — what runs, what is shown | A.4 | #1579 |
| [#1587](https://github.com/everything-project/everything-dev/issues/1587) | A machine-readable unit plan | A.5 | #1579, #1585 |
| [#1586](https://github.com/everything-project/everything-dev/issues/1586) | Rows for what the operator named — builders fold in | C.3 | #1579 |
| [#1581](https://github.com/everything-project/everything-dev/issues/1581) | Exit hygiene — unmount, flush, drain, exit | C.5, B.10 | — |
| [#1588](https://github.com/everything-project/everything-dev/issues/1588) | Append-only session view by default | C.2, C.4 | #1582 |

Recommendation A.6 ("keep the supervisor in-house") is a decision, not a ticket.
#1578 excludes the stack payload — that is #1515's scope.

## What NOT to adopt

| Not this | Because |
|---|---|
| A generic runner as supervisor (Turborepo, Nx, overmind, Honcho, process-compose, Compose) | ADR 0051: children are artifact servers; serving moves in the host; `host-module` units are in-process (ADR 0048 §5). Compose additionally needs containers, which the PGlite-only dev model (ADR 0038/0044) excludes. |
| Task-graph hashing and caching (Turbo/Nx) | A dev boot is not a cacheable task; the binding constraint is the port block (ADR 0012), not task inputs. |
| Log-string readiness (Nx `readyWhen.logMatches`, process-compose `process_log_ready`) | ADR 0048 §4: "Stdout regex is display classification only, never boot-blocking." process-compose itself marks the log condition incompatible with its readiness probe. |
| `pino` as a dependency | Duplicates `LogPipeline`; the worker model addresses a throughput problem the dev session does not have. |
| An OpenTelemetry SDK or collector | A dev session needs the vocabulary, not an export pipeline. |
| Ink as a dependency, or an alternate-screen-only view | The CLI is clack + chalk (`packages/everything-dev/package.json:480`, `:491`); Ink adds a React renderer to do what one formatter and cursor primitives can. The alternate screen discards scrollback (Ink's own note) and the repo's repaint already clips on small terminals. |
| PTY-attached children (Nx pseudo-terminal, overmind's tmux, process-compose `is_interactive`) | Children must stay piped for the single demux point (`process.ts:128`) and group-signalled; a PTY reintroduces direct-to-terminal writes. |
| Unprefixed interleaving as the default (`turbo --log-prefix=none`, Nx `stream-without-prefixes`) | Turborepo's help text: removing prefixes "can make it difficult to associate logs with tasks". `renderLogLine`'s `[source]` stays. |
| `::group::` markers outside CI | Noise on a terminal; Turborepo switches to grouped output only when it detects `GITHUB_ACTIONS`. |
| Rewriting "dynamic" output for agents | Nx #35144: ANSI cursor rewrites "cause severe context pollution" in a raw stream. |
| `console.*` monkey-patching as the logging API | Keep the patch as a capture boundary for third-party code only (Ink's `patchConsole` is exactly that and nothing more). |
| Deleting the name `BOS_DEV_STATIC` wholesale | Parent-side filter (vestigial) and child-side env (load-bearing) share the name with different meanings. |

## Not verified in this pass

- The Go port of Honcho: neither `nickthecook/honcho` nor `bowenislandai/honcho` resolved
  (404) on 2026-12-14; only the Python original (`nickstenning/honcho`) is cited. Its
  restart and supervision semantics were not read.
- Compose's per-service log-driver attribute (`logging`) lives on the container-spec page,
  which was not fetched; only `attach`, `restart` and the `compose logs` flags are cited.
- The rendering internals of the Nx and Turborepo TUIs were not read; only their
  documented gating (no TTY / CI) and, for Turborepo, one source comment.
- "10 plugins + 8 builder rows" is taken from the task brief; the mechanism that produces
  it (`boot.ts:348` + `dev-render.ts:141`, `:233`) is confirmed in code, the count is not.
- The clack spinner was read on `main`; whether `@clack/prompts ^0.10.1` exposes any
  pause/resume for foreign writers was not checked.
- Whether the UI reports React error-boundary recoveries to the host was not examined;
  only the three capture paths in `CLIENT_SCRIPT` are.
- Vite's own child-process demux: Vite has none to cite (it is the child); Vitest stands
  in for the workspace tool that relays worker console output.

## Sources

All fetched 2026-12-14.

- Turborepo — [`turbo run`](https://turborepo.dev/docs/reference/run) ·
  [`turbo watch`](https://turborepo.dev/docs/reference/watch) ·
  [`task_graph/visitor/mod.rs`](https://github.com/vercel/turborepo/blob/859c629b/crates/turborepo-lib/src/task_graph/visitor/mod.rs) ·
  [`opts.rs`](https://github.com/vercel/turborepo/blob/859c629b/crates/turborepo-lib/src/opts.rs) ·
  [`cli/mod.rs`](https://github.com/vercel/turborepo/blob/5677b171/crates/turborepo-lib/src/cli/mod.rs) ·
  [`turborepo-log/src/sink.rs`](https://github.com/vercel/turborepo/blob/859c629b/crates/turborepo-log/src/sink.rs) ·
  [`commands/run.rs`](https://github.com/vercel/turborepo/blob/859c629bc401f239ac7980a132746ca90478e17c/crates/turborepo-lib/src/commands/run.rs) ·
  [#12315](https://github.com/vercel/turborepo/pull/12315) ·
  [#12343](https://github.com/vercel/turborepo/pull/12343)
- Nx — [commands](https://nx.dev/docs/reference/nx-commands) ·
  [project configuration](https://nx.dev/docs/reference/project-configuration) ·
  [running tasks](https://nx.dev/docs/getting-started/tutorials/running-tasks) ·
  [Terminal UI](https://nx.dev/docs/kb/terminal-ui) ·
  [`run-command.ts`](https://github.com/nrwl/nx/blob/master/packages/nx/src/tasks-runner/run-command.ts) ·
  [`forked-process-task-runner.ts`](https://github.com/nrwl/nx/blob/master/packages/nx/src/tasks-runner/forked-process-task-runner.ts) ·
  [`node-child-process.ts`](https://github.com/nrwl/nx/blob/master/packages/nx/src/tasks-runner/running-tasks/node-child-process.ts) ·
  [`task-orchestrator.ts`](https://github.com/nrwl/nx/blob/master/packages/nx/src/tasks-runner/task-orchestrator.ts) ·
  [#15586](https://github.com/nrwl/nx/issues/15586) ·
  [#35144](https://github.com/nrwl/nx/discussions/35144)
- process-compose — [README](https://github.com/F1bonacc1/process-compose) ·
  [Processes Lifetime](https://f1bonacc1.github.io/process-compose/launcher/) ·
  [Health Checks](https://f1bonacc1.github.io/process-compose/health/) ·
  [Logger](https://f1bonacc1.github.io/process-compose/logging/) ·
  [TUI](https://f1bonacc1.github.io/process-compose/tui/)
- overmind — [README](https://github.com/DarthSim/overmind)
- Honcho — [nickstenning/honcho](https://github.com/nickstenning/honcho) ·
  [Using Procfiles](https://honcho.readthedocs.io/en/stable/using_procfiles.html)
- Docker Compose — [`compose up`](https://docs.docker.com/reference/cli/docker/compose/up/) ·
  [`compose logs`](https://docs.docker.com/reference/cli/docker/compose/logs/) ·
  [services](https://docs.docker.com/reference/compose-file/services/) ·
  [startup order](https://docs.docker.com/compose/how-tos/startup-order/) ·
  [`cmd/formatter/shortcut.go` v5.8.1](https://github.com/docker/compose/blob/v5.8.1/cmd/formatter/shortcut.go)
- OpenTelemetry — [Logs Data Model](https://opentelemetry.io/docs/specs/otel/logs/data-model/)
- pino — [README](https://github.com/pinojs/pino#readme) ·
  [transports.md](https://github.com/pinojs/pino/blob/main/docs/transports.md) ·
  [api.md](https://github.com/pinojs/pino/blob/main/docs/api.md) ·
  [asynchronous.md](https://github.com/pinojs/pino/blob/main/docs/asynchronous.md)
- GitHub Actions — [Workflow commands](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/workflow-commands-for-github-actions)
- Vite — [`packages/vite/src/node/logger.ts`](https://github.com/vitejs/vite/blob/main/packages/vite/src/node/logger.ts)
- Vitest — [`packages/vitest/src/node/logger.ts`](https://github.com/vitest-dev/vitest/blob/main/packages/vitest/src/node/logger.ts) ·
  [`onConsoleLog`](https://vitest.dev/config/onconsolelog) · [`silent`](https://vitest.dev/config/silent)
- Next.js — [`logging`](https://nextjs.org/docs/app/api-reference/config/next-config-js/logging) ·
  [`browserDebugInfoInTerminal` (v15)](https://nextjs.org/docs/15/app/api-reference/config/next-config-js/browserDebugInfoInTerminal) ·
  [`server/dev/browser-logs/receive-logs.ts`](https://github.com/vercel/next.js/blob/canary/packages/next/src/server/dev/browser-logs/receive-logs.ts) ·
  [#88857](https://github.com/vercel/next.js/pull/88857)
- Ink — [README (`<Static>`)](https://github.com/vadimdemedes/ink#static) ·
  [patch-console](https://github.com/vadimdemedes/patch-console)
- clack — [`packages/prompts/src/spinner.ts`](https://github.com/bombshell-dev/clack/blob/main/packages/prompts/src/spinner.ts)
- Terminal — [XTerm Control Sequences](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html) ·
  [Node.js `readline`](https://nodejs.org/api/readline.html)
- Repo — `docs/adr/0048-the-boot-seam.md` · `docs/adr/0051-dev-plugin-adopt.md` ·
  `docs/plans/069-single-runtime-dev-implementation.md` ·
  `docs/plans/082-composition-observability.md` ·
  `packages/everything-dev/tests/unit/dev-static-slots.test.ts` ·
  `repos/effect/packages/effect/src/Effect.ts` · `repos/effect/packages/effect/src/Logger.ts` ·
  `repos/effect/packages/effect/src/internal/effect.ts` ·
  [#353](https://github.com/everything-project/everything-dev/issues/353)
