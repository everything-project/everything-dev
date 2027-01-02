import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import { MF_MANIFEST_FILENAME } from "every-plugin/build/artifact-names";
import { pgliteDefaultUrlForSlug } from "../../db/binding";
import { DEFAULT_HOST_PORT } from "../../infra/ports";
import { runIo } from "../platform/node-io";
import { REGISTRY_NAMESPACE_MAINNET } from "../registry/client";
import { formatElapsed, stepFail, stepOk } from "./output";
import {
  evaluateComposePayloadRemotes,
  extractComposePayload,
  type HydrationBrowser,
  runHydrationCheck,
} from "./smoke-hydration";

/**
 * The runtime-image boot gate: boots a runtime image the way production
 * boots — identity from BOS_ACCOUNT/BOS_GATEWAY env and the published config
 * from the registry — and asserts the boot surface: /health, one SSR page
 * (including the HostSurface/status-sphere markers on rendered documents —
 * ADR 0059 §1), the OpenAPI spec, the `bos check` composition + pins legs
 * in-image (the retired `bos mf check` / `bos verify` verdicts — #1910; the
 * pins leg walks at `entries` depth for the full pin→bytes proof), and
 * one client hydration of the app's standard route (`/`) against the served
 * compose payload (#1461 — the standard pathway, never a plugin-owned route,
 * so the gate cannot fail on an optional plugin whose features are disabled
 * by unset secrets). Health/SSR/API polls run
 * concurrently against a shared boot deadline; a container that exits early
 * fails fast (the start stack exits non-zero when a service fails to boot),
 * and the failure path probes the CDN from inside the container to classify
 * network-class vs app-class boot failures before stopping gracefully (the
 * dev-session finalizer flushes its pending log lines on SIGTERM) and
 * capturing the full container stdout and session logs to `.bos/logs/smoke`.
 *
 * As the post-publish step of `bos deploy --smoke`, this is the lockstep gate
 * between the published config and the Railway promotion: an image that
 * cannot boot against its own bundles never reaches production.
 */

export interface SmokeOptions {
  readonly image: string;
  readonly port?: number;
  readonly keep?: boolean;
  readonly account?: string;
  readonly gateway?: string;
  readonly apiDatabaseUrl?: string;
  readonly authDatabaseUrl?: string;
  readonly authSecret?: string;
  readonly requireSmoke?: boolean;
  readonly docker?: DockerAdapter;
  readonly hydrationBrowser?: HydrationBrowser;
}

interface SmokeResult {
  readonly ok: boolean;
  readonly image: string;
  readonly summary?: string;
  readonly diagnosis?: string;
  readonly error?: string;
}

const BOOT_DEADLINE_MS = 240_000;
const POLL_INTERVAL_MS = 1_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface DockerResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type DockerAdapter = (args: readonly string[]) => DockerResult;

const dockerCli: DockerAdapter = (args) => {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.error) {
    return {
      status: -1,
      stdout: "",
      stderr: `docker ${args[0]} failed to spawn: ${result.error.message}`,
    };
  }
  return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

async function fetchStatusOk(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} → ${response.status}`);
  return response;
}

async function pollUntil<T extends string>(
  name: string,
  check: () => Promise<T>,
  deadlineMs = BOOT_DEADLINE_MS,
): Promise<T> {
  const startedAt = Date.now();
  const deadline = startedAt + deadlineMs;
  let lastFailure = "no attempt";
  while (Date.now() < deadline) {
    try {
      const detail = await check();
      console.log(`  ✓ ${name} — ${detail} (ready in ${formatElapsed(Date.now() - startedAt)})`);
      return detail;
    } catch (error) {
      const base = error instanceof Error ? error.message : String(error);
      const cause =
        error instanceof Error && error.cause instanceof Error ? ` — ${error.cause.message}` : "";
      lastFailure = base + cause;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `${name} did not pass within ${formatElapsed(deadlineMs)} — last failure: ${lastFailure}`,
  );
}
function watchContainerExit(
  container: string,
  docker: DockerAdapter,
): {
  done: Promise<"exited" | undefined>;
  abort: () => void;
} {
  const controller = { aborted: false };
  const done = (async () => {
    while (!controller.aborted) {
      const state = docker(["inspect", "-f", "{{.State.Running}}", container]);
      if ((state.stdout ?? "").trim() === "false") return "exited" as const;
      await sleep(2_000);
    }
    return undefined;
  })();
  return { done, abort: () => (controller.aborted = true) };
}

/** While the container is still running, probe the CDN from inside it — a
 * boot failure on :3000 is either the CDN edge (network-class: unreachable,
 * 429/5xx, challenge) or a boot bug (module eval, shared-dependency conflict,
 * server start), and the two need opposite fixes. Falls back to a one-off
 * container from the same image (equivalent network class) when the boot
 * container already exited. */
function probeCdnFromContainer(
  container: string,
  image: string,
  account: string,
  gateway: string,
  docker: DockerAdapter,
): string {
  const cdnBase = process.env.SMOKE_CDN_BASE ?? "https://cdn.everything.dev";
  const base = `${cdnBase}/bundles/${account}/${gateway}/host`;
  const script = `
const base = ${JSON.stringify(base)};
(async () => {
  const urls = [base + "/${MF_MANIFEST_FILENAME}"];
  try {
    const manifest = await fetch(urls[0]).then((r) => (r.ok ? r.json() : null));
    const expose = manifest?.exposes?.[0] ?? {};
    const files = expose.assets?.js?.sync ?? expose.files?.js?.sync ?? [];
    for (const f of files.slice(0, 3)) urls.push(base + "/" + f);
  } catch {}
  for (const url of urls) {
    try {
      const res = await fetch(url);
      const bytes = res.ok ? (await res.arrayBuffer()).byteLength : 0;
      console.log("probe " + url + " -> " + res.status + (bytes ? " " + bytes + "B" : ""));
    } catch (error) {
      console.log("probe " + url + " -> FETCH_FAILED " + String(error));
    }
  }
})();
`;
  let probe = docker(["exec", container, "node", "-e", script]);
  if (probe.status !== 0) {
    probe = docker(["run", "--rm", image, "node", "-e", script]);
  }
  const output = `${probe.stdout}${probe.stderr}`.trim();
  console.error("--- in-container CDN probe ---");
  if (output) console.error(output);
  else console.error(`(no output — probe exit ${probe.status}: ${probe.stderr.trim()})`);
  const verdicts = output
    .split("\n")
    .filter((line) => line.startsWith("probe "))
    .map((line) => {
      const status = line.split(" -> ")[1] ?? "";
      if (status.startsWith("FETCH_FAILED")) return "unreachable";
      const code = Number.parseInt(status, 10);
      if (code === 200) return "ok";
      return "edge-error";
    });
  return verdicts.length === 0
    ? "probe did not run — see probe exit above"
    : verdicts.every((v) => v === "ok")
      ? "CDN reachable from inside the container — app-class boot failure; the cause is in the captured logs, not the network"
      : verdicts.some((v) => v === "unreachable")
        ? "CDN unreachable from inside the container — network-class failure (runner egress or CDN edge)"
        : "CDN answered non-200 from inside the container — edge or published-config mismatch (see statuses above)";
}

/** Copy the stack's .bos/logs out of the container (into the CI artifact
 * path) and capture the full container stdout — the failure reason for a
 * failed service only exists inside the container, which otherwise gets
 * deleted, and a tail window can cut the error behind spinner output. */
const captureContainerLogs = async (
  container: string,
  dockerLogs: string[],
  docker: DockerAdapter,
): Promise<void> => {
  const target = join(".bos", "logs", "smoke");
  await runIo(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(target, { recursive: true });
    }),
  ).catch(() => {});
  const cp = docker(["cp", `${container}:/app/.bos/logs/.`, target]);
  if (cp.status !== 0) {
    console.error(`smoke: could not copy container logs: ${cp.stderr.trim()}`);
  } else {
    const walk = async (dir: string): Promise<string[]> => {
      const entries = await runIo(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          return yield* fs.readDirectoryEntries(dir);
        }),
      ).catch(() => []);
      return Promise.all(
        [...entries]
          .sort((a, b) => a.name.localeCompare(b.name))
          .flatMap(async (entry) =>
            entry.type === "Directory" ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
          ),
      ).then((nested) => nested.flat());
    };
    for (const file of await walk(target)) {
      if (!file.endsWith(".log")) continue;
      const lines = (
        await runIo(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            return yield* fs.readFileString(file, "utf8");
          }),
        ).catch(() => "")
      ).split("\n");
      console.error(`--- ${file} (last 60 of ${lines.length} lines) ---`);
      console.error(lines.slice(-60).join("\n"));
    }
  }
  await runIo(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(join(target, "smoke-stdout.log"), dockerLogs.join("\n"));
    }),
  ).catch(() => {});
  console.error(
    `--- container stdout (full, ${dockerLogs.length} lines) → ${target}/smoke-stdout.log ---`,
  );
  console.error(dockerLogs.slice(-100).join("\n"));
};

export async function runSmoke(options: SmokeOptions): Promise<SmokeResult> {
  const port = options.port ?? DEFAULT_HOST_PORT;
  const keep = options.keep ?? false;
  const baseUrl = `http://localhost:${port}`;
  const container = `everything-dev-smoke-${process.pid}`;
  const image = options.image;
  const docker = options.docker ?? dockerCli;

  const envPairs: Record<string, string> = {
    BOS_ACCOUNT: options.account ?? process.env.SMOKE_BOS_ACCOUNT ?? REGISTRY_NAMESPACE_MAINNET,
    BOS_GATEWAY: options.gateway ?? process.env.SMOKE_BOS_GATEWAY ?? "everything.dev",
    API_DATABASE_URL:
      options.apiDatabaseUrl ??
      process.env.SMOKE_API_DATABASE_URL ??
      pgliteDefaultUrlForSlug("api"),
    AUTH_DATABASE_URL:
      options.authDatabaseUrl ??
      process.env.SMOKE_AUTH_DATABASE_URL ??
      pgliteDefaultUrlForSlug("auth"),
    BETTER_AUTH_SECRET:
      options.authSecret ??
      process.env.SMOKE_BETTER_AUTH_SECRET ??
      "smoke-test-secret-do-not-use-in-production",
  };

  const up = docker([
    "run",
    "-d",
    "--name",
    container,
    "-p",
    `${port}:${port}`,
    ...Object.entries(envPairs).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
    image,
  ]);
  if (up.status !== 0) {
    return { ok: false, image, error: `docker run failed: ${up.stderr.trim()}` };
  }

  try {
    const exitWatch = watchContainerExit(container, docker);
    const bootChecks = Promise.all([
      pollUntil("health", () =>
        fetchStatusOk(`${baseUrl}/health`).then(async (r) => {
          const health = (await r.json()) as {
            status?: string;
            snapshot?: { booted?: boolean };
            error?: string;
            failures?: string[];
            warning?: string;
          };
          if (health.snapshot?.booted) {
            throw new Error(
              "/health reports snapshot provenance on a registry-sourced boot — the degraded rung triggered on a healthy publish",
            );
          }
          if (typeof health.status === "string" && health.status !== "ready") {
            const detail =
              [health.error, health.failures?.join("; "), health.warning]
                .filter((entry) => typeof entry === "string" && entry.length > 0)
                .join("; ") || "no failure detail served";
            throw new Error(
              `/health reports ${health.status} (HTTP ${r.status}) — the gate reads the body, not the status code: ${detail}`,
            );
          }
          return `status ${r.status}${health.status ? ` (${health.status})` : ""}`;
        }),
      ),
      pollUntil("ssr page", async () => {
        const response = await fetchStatusOk(`${baseUrl}/`);
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.includes("text/html")) throw new Error(`/ content-type ${contentType}`);
        const body = await response.text();
        if (!/<html/i.test(body)) throw new Error("/ did not return an HTML document");
        if (body.includes("SSR unavailable")) {
          throw new Error("/ served the client-shell fallback — the server render failed");
        }
        return `${body.length} bytes`;
      }),
      pollUntil("api spec", async () => {
        const response = await fetchStatusOk(`${baseUrl}/api/spec.json`);
        const spec = (await response.json()) as { openapi?: unknown; paths?: unknown };
        if (!spec.openapi && !spec.paths) {
          throw new Error("/api/spec.json is not an OpenAPI document");
        }
        return `${Object.keys((spec.paths as Record<string, unknown>) ?? {}).length} paths`;
      }),
    ]);
    bootChecks.catch(() => {});
    exitWatch.done.catch(() => {});
    const outcome = await Promise.race([
      bootChecks.then(() => "ready" as const),
      exitWatch.done,
    ]).finally(() => {
      exitWatch.abort();
    });
    if (outcome === "exited") {
      throw new Error(
        "boot container exited — a service failed to start (the cause is in the captured logs below)",
      );
    }
    const [health, ssr, api] = await bootChecks;
    console.log(`  ℹ health: ${health}; ssr: ${ssr}; api: ${api}`);
    console.log(`  … surface markers (ADR 0059 §1)`);
    const document = await fetchStatusOk(`${baseUrl}/`).then((r) => r.text());
    let surface: string;
    if (document.includes('data-everything-ssr="true"')) {
      if (!document.includes("data-host-surface")) {
        throw new Error(
          "SSR document is missing the data-host-surface marker — the root route must render <HostSurface> (ADR 0059 §1)",
        );
      }
      if (!document.includes('data-testid="host-surface.sphere"')) {
        throw new Error(
          'SSR document is missing the runtime control (data-testid="host-surface.sphere") — HostSurface must mount the status sphere (ADR 0059 §1)',
        );
      }
      surface = "host surface + runtime control asserted";
    } else {
      surface = "client shell — markers hydrate client-side (asserted by the browser spec)";
    }
    console.log(`  ℹ surface: ${surface}`);

    console.log(`  … compose payload remotes`);
    const compose = extractComposePayload(document);
    if (compose === undefined) {
      console.log(
        "  ⚠ compose remotes — the served document embeds no compose payload — plugin-free deployment, nothing to assert",
      );
    } else {
      const remotesVerdict = evaluateComposePayloadRemotes(compose);
      if (remotesVerdict.status === "failed") {
        throw new Error(`compose remotes gate failed — ${remotesVerdict.detail}`);
      }
      console.log(`  ℹ compose remotes: ${remotesVerdict.detail}`);
    }

    console.log(`  … hydration on the standard route (#1461)`);
    const hydration = await runHydrationCheck({
      baseUrl,
      document,
      requireSmoke: options.requireSmoke ?? false,
      ...(options.hydrationBrowser ? { browser: options.hydrationBrowser } : {}),
    });
    let hydrateNote: string;
    if (hydration.status === "failed") {
      throw new Error(hydration.detail);
    }
    if (hydration.status === "skipped") {
      console.log(`  ⚠ hydrate skipped — ${hydration.detail}`);
      hydrateNote = `skipped — ${hydration.detail}`;
    } else {
      console.log(`  ℹ hydrate: ${hydration.detail}`);
      hydrateNote = hydration.detail;
    }

    console.log(`  … bos check --leg composition (in-image)`);
    const mf = await pollUntil(
      "bos check --leg composition",
      async () => {
        const result = docker([
          "exec",
          container,
          "node",
          "./node_modules/everything-dev/dist/cli.mjs",
          "check",
          "--leg",
          "composition",
        ]);
        if (result.status !== 0) {
          throw new Error(
            `bos check --leg composition failed (exit ${result.status})\n${result.stdout}${result.stderr}`,
          );
        }
        return (result.stdout.trim().split("\n").at(-1) ?? "").slice(0, 400);
      },
      60_000,
    );
    console.log(`  … bos check --leg pins (in-image)`);
    const chain = await pollUntil(
      "bos check --leg pins",
      async () => {
        const result = docker([
          "exec",
          container,
          "node",
          "./node_modules/everything-dev/dist/cli.mjs",
          "check",
          "--leg",
          "pins",
          "--depth",
          "entries",
        ]);
        if (result.status !== 0) {
          throw new Error(
            `bos check --leg pins failed (exit ${result.status})\n${result.stdout}${result.stderr}`,
          );
        }
        return (result.stdout.trim().split("\n").at(-1) ?? "").slice(0, 400);
      },
      120_000,
    );
    console.log(`  … platform manifest (in-image)`);
    const platformResult = docker([
      "exec",
      container,
      "node",
      "-e",
      `const m = JSON.parse(require('fs').readFileSync('./packages/everything-dev/dist/platform-manifest.json','utf8')); if (m.kind !== 'everything-dev/platform-manifest' || !m.frameworkVersion) process.exit(1); console.log(m.frameworkVersion)`,
    ]);
    if (platformResult.status !== 0) {
      throw new Error(
        `in-image platform manifest missing or invalid — the image was not built with the release contract (ADR 0034)\n${platformResult.stdout}${platformResult.stderr}`,
      );
    }
    const platformVersion = platformResult.stdout.trim();

    const sizeResult = docker(["image", "inspect", "-f", "{{.Size}}", image]);
    if (sizeResult.status !== 0) throw new Error(`image inspect failed: ${sizeResult.stderr}`);
    const mb = (Number(sizeResult.stdout.trim()) / (1024 * 1024)).toFixed(1);
    console.log(`  ℹ image size: ${mb} MB (${image})`);

    const summary = `health: ${health}; ssr: ${ssr}; api: ${api}; surface: ${surface}; hydrate: ${hydrateNote}; composition: ${mf}; pins: ${chain}; platform: ${platformVersion}`;
    stepOk("boot gate passed");
    return { ok: true, image, summary };
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    stepFail(`boot gate failed — ${failure}`);
    const diagnosis = probeCdnFromContainer(
      container,
      image,
      envPairs.BOS_ACCOUNT,
      envPairs.BOS_GATEWAY,
      docker,
    );
    console.error(`smoke diagnosis: ${diagnosis}`);
    const stop = docker(["stop", "-t", "15", container]);
    if (stop.status !== 0) {
      console.error(`smoke: graceful stop failed — ${stop.stderr.trim()}`);
    }
    const logs = docker(["logs", container]);
    await captureContainerLogs(container, `${logs.stdout}${logs.stderr}`.split("\n"), docker);
    if (/pins no version manifest|redeploy required/i.test(`${logs.stdout}${logs.stderr}`)) {
      console.error(
        "smoke: the published config predates version-manifest pins — run `bos deploy` to republish with pins; the smoke gate goes green after that",
      );
    }
    return { ok: false, image, diagnosis, error: failure };
  } finally {
    if (!keep) docker(["rm", "-f", container]);
    else console.log(`smoke: kept container ${container}`);
  }
}
