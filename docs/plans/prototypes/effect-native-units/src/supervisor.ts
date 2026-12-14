/**
 * The supervisor — the "managed" half of the spike. Boots units on their
 * descriptor carriers, health-probes them, merges their logs and usage events
 * into one stream, restarts crashed programs with backoff, and serves the
 * dashboard. It is the prototype's stand-in for what `bos dev` + the
 * deployment plane are in production.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Effect, Layer } from "effect";
import {
  buildUnitRuntime,
  contractServiceLayer,
  inProcessCarrier,
  wireCarrier,
  type CallContext,
  type CarrierClient,
  type UnitRuntime,
} from "./bridge";
import type { UsageEvent } from "./context";
import { DASHBOARD_PORT, type Descriptor, type UnitSpec } from "./descriptor";

const require = createRequire(import.meta.url);
const PROTO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = path.join(PROTO_ROOT, "src");

export type UnitStatus = "booting" | "healthy" | "degraded" | "crashed";

interface UnitState {
  key: string;
  spec: UnitSpec;
  status: UnitStatus;
  carrierLabel: string;
  latencyMs: number | null;
  boots: number;
  restarts: number;
  startedAt: number | null;
  error?: string;
  child?: ChildProcess;
  runtime?: UnitRuntime;
  router?: unknown;
  client?: CarrierClient<never>;
  lastSpawnAt?: number;
}

export class Supervisor {
  private readonly units = new Map<string, UnitState>();
  private readonly usage: UsageEvent[] = [];
  private readonly logs: Array<{ ts: number; unit: string; line: string }> = [];
  private readonly bootedAt = Date.now();
  private healthTimer?: ReturnType<typeof setInterval>;
  private server?: ReturnType<typeof createServer>;

  constructor(private readonly descriptor: Descriptor) {}

  // ── sinks — in-process units share these directly; programs feed the same
  //    stores through their stdout pipe ──
  private readonly sinks = {
    usage: {
      record: (event: UsageEvent) => {
        this.usage.push(event);
        if (this.usage.length > 500) this.usage.splice(0, this.usage.length - 500);
      },
    },
    log: (unit: string, line: string) => {
      this.logs.push({ ts: Date.now(), unit, line });
      if (this.logs.length > 400) this.logs.splice(0, this.logs.length - 400);
    },
  };

  log(unit: string, line: string): void {
    this.sinks.log(unit, line);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // boot
  // ─────────────────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    const order = this.bootOrder();
    for (const key of order) {
      await this.bootUnit(key);
    }
    this.healthTimer = setInterval(() => void this.probeAll(), 1500);
    await this.serveDashboard();
  }

  private bootOrder(): string[] {
    const keys = Object.keys(this.descriptor.units);
    const done = new Set<string>();
    const order: string[] = [];
    const visit = (key: string) => {
      if (done.has(key)) return;
      done.add(key);
      for (const dep of this.descriptor.units[key]?.dependsOn ?? []) visit(dep);
      order.push(key);
    };
    for (const key of keys) visit(key);
    return order;
  }

  /** The carrier client for a unit — the ONLY placement decision in the code. */
  clientFor(key: string): CarrierClient<never> {
    const unit = this.units.get(key);
    if (!unit) throw new Error(`unit not booted: ${key}`);
    if (unit.spec.carrier === "program" && unit.spec.port) {
      return wireCarrier(`http://127.0.0.1:${unit.spec.port}`);
    }
    return inProcessCarrier(unit.router, unit.runtime as UnitRuntime, {
      usage: this.sinks.usage,
      log: (line: string) => this.sinks.log(key, line),
    });
  }

  carrierLabel(key: string): string {
    const spec = this.descriptor.units[key];
    if (!spec) return "unknown";
    return spec.carrier === "program" ? `program :${spec.port}` : "in-process";
  }

  async bootUnit(key: string): Promise<UnitState> {
    const spec = this.descriptor.units[key];
    let unit = this.units.get(key);
    if (!unit) {
      unit = {
        key,
        spec,
        status: "booting",
        carrierLabel: this.carrierLabel(key),
        latencyMs: null,
        boots: 0,
        restarts: 0,
        startedAt: null,
      };
      this.units.set(key, unit);
    }
    unit.status = "booting";
    unit.error = undefined;
    unit.boots += 1;
    unit.lastSpawnAt = Date.now();

    try {
      if (spec.carrier === "program") {
        await this.bootProgram(unit);
      } else {
        await this.bootInProcess(unit);
      }
      const latency = await this.probe(unit);
      unit.latencyMs = latency;
      unit.status = "healthy";
      unit.startedAt = Date.now();
      this.sinks.log(key, `booted healthy in ${Date.now() - (unit.lastSpawnAt ?? 0)}ms`);
    } catch (error) {
      unit.status = "degraded";
      unit.error = String(error).slice(0, 200);
      this.sinks.log(key, `BOOT FAILED: ${unit.error}`);
    }
    return unit;
  }

  private async bootProgram(unit: UnitState): Promise<void> {
    const port = unit.spec.port ?? 0;
    const entry = path.join(SRC_ROOT, "units", unit.key, "program.ts");
    let tsxCli: string;
    try {
      tsxCli = require.resolve("tsx/cli");
    } catch {
      tsxCli = path.join(path.dirname(require.resolve("tsx/package.json")), "dist", "cli.mjs");
    }

    const child = spawn(process.execPath, [tsxCli, entry], {
      cwd: PROTO_ROOT,
      env: { ...process.env, UNIT_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout?.on("data", (chunk: Buffer) => this.pipeChild(unit.key, String(chunk)));
    child.stderr?.on("data", (chunk: Buffer) => this.pipeChild(unit.key, String(chunk)));
    child.on("exit", (code) => {
      // only react if this child is still the registered one (a respawn
      // replaces the reference before the old process's exit fires)
      if (this.units.get(unit.key)?.child !== child) return;
      this.sinks.log(unit.key, `exited (code ${code}) — supervisor will restart it`);
      unit.status = "crashed";
      unit.startedAt = null;
      const attempt = unit.restarts + 1;
      const backoff = Math.min(1000 * 2 ** Math.min(attempt - 1, 3), 5000);
      setTimeout(() => {
        if (this.units.get(unit.key)?.child !== child) return;
        unit.restarts += 1;
        void this.bootUnit(unit.key);
      }, backoff);
    });

    unit.child = child;
    unit.router = undefined;
    unit.runtime = undefined;
    unit.client = wireCarrier(`http://127.0.0.1:${port}`);
    await this.waitHealthy(`http://127.0.0.1:${port}/health`, 20_000);
  }

  private async bootInProcess(unit: UnitState): Promise<void> {
    const mod = (await import(path.join(SRC_ROOT, "units", unit.key, "handlers.ts"))) as {
      router: unknown;
    };
    const svc = (await import(path.join(SRC_ROOT, "units", unit.key, "service.ts"))) as {
      Live: import("effect").Layer.Layer<unknown, unknown, never>;
      requires?: Record<string, import("effect").Context.Key<unknown, unknown>>;
    };

    // the unit's layer carries its requirements in R — the supervisor
    // satisfies each declared sibling from the descriptor's carrier. This is
    // the whole placement story: units expose R, the runtime owner provides.
    let layer: import("effect").Layer.Layer<unknown, unknown, never> = svc.Live;
    for (const dep of unit.spec.dependsOn ?? []) {
      const other = this.units.get(dep);
      if (!other || other.status !== "healthy") {
        throw new Error(`dependency ${dep} is not healthy (${other?.status ?? "not booted"})`);
      }
      const tag = svc.requires?.[dep];
      if (!tag) {
        throw new Error(`unit ${unit.key} does not declare a requirement tag for ${dep}`);
      }
      layer = Layer.provide(layer, contractServiceLayer(tag, this.clientFor(dep)));
    }

    const runtime = await Effect.runPromise(buildUnitRuntime(layer)).catch((error) => {
      throw new Error(`layer build failed: ${String(error).slice(0, 160)}`);
    });

    unit.runtime = runtime;
    unit.router = mod.router;
    unit.child = undefined;
    unit.client = this.clientFor(unit.key);
  }

  private pipeChild(key: string, chunk: string): void {
    for (const rawLine of chunk.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("@usage ")) {
        try {
          this.sinks.usage.record(JSON.parse(line.slice(7)) as UsageEvent);
        } catch {
          this.sinks.log(key, line);
        }
        continue;
      }
      this.sinks.log(key, line);
    }
  }

  private async waitHealthy(url: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(700) });
        if (response.ok) return;
      } catch {
        // not up yet
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`unit did not become healthy at ${url} within ${timeoutMs}ms`);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // health
  // ─────────────────────────────────────────────────────────────────────────

  private async probe(unit: UnitState): Promise<number> {
    const started = Date.now();
    const client = unit.client ?? this.clientFor(unit.key);
    const ping = (client({ feature: "supervisor" }) as unknown as {
      ping: (input: Record<string, never>) => Promise<unknown>;
    }).ping;
    await ping({});
    return Date.now() - started;
  }

  private async probeAll(): Promise<void> {
    for (const unit of this.units.values()) {
      if (unit.status === "crashed" || unit.status === "booting") continue;
      try {
        unit.latencyMs = await this.probe(unit);
        if (unit.status !== "healthy") {
          unit.status = "healthy";
          unit.startedAt = unit.startedAt ?? Date.now();
        }
      } catch (error) {
        unit.latencyMs = null;
        unit.status = unit.spec.carrier === "program" ? "crashed" : "degraded";
        unit.error = String(error).slice(0, 160);
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // managed actions
  // ─────────────────────────────────────────────────────────────────────────

  /** Take a unit down the hard way — the supervisor brings it back. */
  async crashUnit(key: string): Promise<string> {
    const unit = this.units.get(key);
    if (!unit) return `no such unit: ${key}`;
    if (unit.spec.carrier === "program") {
      try {
        const client = unit.client ?? this.clientFor(key);
        await (client({ feature: "dashboard" }) as unknown as {
          crash: () => Promise<unknown>;
        }).crash();
        return `${key} crashed via its own procedure — supervisor restarting`;
      } catch {
        // the unit exits mid-response — a dropped connection IS the crash signal
        return `${key} exited mid-response (expected) — supervisor restarting`;
      }
    }
    // in-process: the crash procedure would exit OUR process — restart the
    // unit's layer instead (close scope → rebuild), which is what a defect
    // recovery would do
    await unit.runtime?.close();
    await this.bootUnit(key);
    return `${key} runtime closed and rebuilt — supervisor recovery`;
  }

  /** Reach a unit through its contract, with a feature label. */
  async call<T>(key: string, feature: string, fn: (client: never) => Promise<T>): Promise<T> {
    const unit = this.units.get(key);
    if (!unit || !unit.client) throw new Error(`unit not available: ${key}`);
    const client = unit.client({ feature } satisfies CallContext) as never;
    return fn(client);
  }

  state() {
    return {
      bootedAt: this.bootedAt,
      units: [...this.units.values()].map((unit) => ({
        key: unit.key,
        carrier: unit.carrierLabel,
        status: unit.status,
        latencyMs: unit.latencyMs,
        boots: unit.boots,
        restarts: unit.restarts,
        uptimeMs: unit.startedAt ? Date.now() - unit.startedAt : null,
        error: unit.error ?? null,
      })),
      usage: this.usage.slice(-200).reverse(),
      logs: this.logs.slice(-150).reverse(),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // dashboard
  // ─────────────────────────────────────────────────────────────────────────

  private async serveDashboard(): Promise<void> {
    const { readFile } = await import("node:fs/promises");
    const dashboardPath = path.join(SRC_ROOT, "dashboard", "index.html");
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${DASHBOARD_PORT}`);
      if (url.pathname === "/api/state") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(this.state()));
        return;
      }
      if (url.pathname === "/api/actions/crash-vault" && req.method === "POST") {
        const message = await this.crashUnit("vault");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, message }));
        return;
      }
      if (url.pathname === "/api/actions/deploy" && req.method === "POST") {
        try {
          const result = await this.call(
            "orchestrator",
            "dashboard",
            (client) =>
              (
                client as {
                  deploy: (input: { stage: string }) => Promise<unknown>;
                }
              ).deploy({ stage: `dashboard-${Date.now()}` }),
          );
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (error) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(error).slice(0, 200) }));
        }
        return;
      }
      if (url.pathname === "/" || url.pathname === "/dashboard") {
        const html = await readFile(dashboardPath, "utf8");
        res.writeHead(200, { "content-type": "text/html" });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(DASHBOARD_PORT, "127.0.0.1", resolve));
    this.server = server;
  }

  async stop(): Promise<void> {
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.server?.close();
    for (const unit of this.units.values()) {
      unit.child?.kill("SIGTERM");
      await unit.runtime?.close().catch(() => undefined);
    }
  }
}
