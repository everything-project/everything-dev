/**
 * The bridge — the one new primitive the spike is testing.
 *
 *   contract (oRPC/Zod) → typed client → Layer → Context.Service tag → yield* in handlers
 *
 * A sibling dependency is a `Context.Service` tag (a requirement, never an
 * optional lookup). A carrier is which client factory backs that tag's layer:
 * in-process (client over the sibling's live router) or wire (the same contract
 * served by a sibling program). Call sites cannot tell which — placement lives
 * in the descriptor, not in unit code.
 */
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient, RouterContract } from "@orpc/contract";
import { createRouterClient, ORPCError } from "@orpc/server";
import { Context, Effect, Exit, Layer, Scope } from "effect";

// ─────────────────────────────────────────────────────────────────────────────
// CurrentFeature — the managed attribute (the per-call attribution pattern,
// as an Effect requirement instead of ambient async-local storage).
// ─────────────────────────────────────────────────────────────────────────────

export class CurrentFeature extends Context.Service<
  CurrentFeature,
  { readonly feature: string | null }
>()("proto/CurrentFeature") {}

/** Handler entry: scope an effect so nested services read the caller's feature. */
export const featureScoped = (feature: string | null) =>
  Effect.provideService(CurrentFeature, { feature });

export const featureOf = (feature: string | null): Context.Context<CurrentFeature> =>
  Context.make(CurrentFeature, { feature });

// ─────────────────────────────────────────────────────────────────────────────
// Unit runtime — a unit's Layer built once against a long-lived scope, the
// same shape the host builds plugin layers with (Layer.buildWithScope).
// ─────────────────────────────────────────────────────────────────────────────

export interface UnitRuntime {
  /** The services context served as the unit's `effect/context`. */
  readonly context: Context.Context<unknown>;
  /** Finalizers run ( pools, caches, sockets release ) on unit restart/shutdown. */
  readonly close: () => Promise<void>;
}

export const buildUnitRuntime = (
  layer: Layer.Layer<any, unknown, never>,
): Effect.Effect<UnitRuntime, unknown> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(layer, scope).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Scope.close(scope, Exit.void);
          return yield* Effect.fail(error as unknown);
        }),
      ),
    );
    return {
      context,
      close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
    };
  });

// ─────────────────────────────────────────────────────────────────────────────
// Carriers — a carrier is a typed-client FACTORY. One factory per call context,
// so the caller's feature travels on every call (in-process: request context
// merge; wire: the x-feature header). Call sites are carrier-blind.
// ─────────────────────────────────────────────────────────────────────────────

export interface CallContext {
  readonly feature: string | null;
}

export interface CarrierClient<T extends RouterContract> {
  (call: CallContext): ContractRouterClient<T>;
}

/** In-process: an oRPC client over the sibling's live router. No HTTP. */
export const inProcessCarrier = <T extends RouterContract>(
  router: unknown,
  sibling: UnitRuntime,
  base: { usage?: unknown; log?: unknown } = {},
): CarrierClient<T> => {
  return (call) =>
    createRouterClient(router as never, {
      context: {
        feature: call.feature ?? null,
        usage: base.usage,
        log: base.log,
        "effect/context": sibling.context,
      },
    } as never) as unknown as ContractRouterClient<T>;
};

/** Wire: the same contract served by a sibling program over loopback HTTP. */
export const wireCarrier = <T extends RouterContract>(
  baseUrl: string,
  path: `/${string}` = "/rpc",
): CarrierClient<T> => {
  return (call) =>
    createORPCClient(
      new RPCLink({
        origin: baseUrl,
        url: path,
        headers: { "x-feature": call.feature ?? "" },
      }),
    ) as unknown as ContractRouterClient<T>;
};

/** A sibling tag's layer is one line — the carrier choice is the only decision. */
// (removed — superseded by contractServiceLayer below)

// ─────────────────────────────────────────────────────────────────────────────
// Contract → Effect service — the generic lift. A sibling's oRPC contract
// becomes a Context.Service tag whose methods return Effects; the unit
// declares the tag as a requirement and the runtime owner provides the layer.
// No per-sibling adapter, no buildLayer — requirements in R are the declaration.
// ─────────────────────────────────────────────────────────────────────────────

type AnyORPCError = ORPCError<string, unknown>;

type Lift<T> = T extends (...args: infer A) => Promise<infer R>
  ? (...args: A) => Effect.Effect<R, AnyORPCError>
  : (...args: unknown[]) => Effect.Effect<unknown, AnyORPCError>;

export type Effectify<C extends RouterContract> = {
  [K in keyof ContractRouterClient<C>]: Lift<ContractRouterClient<C>[K]>;
};

export const effectClient = <C extends RouterContract>(
  getClient: CarrierClient<C>,
): Effectify<C> =>
  new Proxy({} as Effectify<C>, {
    get: (_target, key: string) =>
      (input: unknown, rest?: unknown) =>
        Effect.gen(function* () {
          const feature = yield* Effect.serviceOption(CurrentFeature);
          const client = getClient({
            feature: feature._tag === "Some" ? feature.value.feature : null,
          });
          return yield* Effect.tryPromise({
            try: () => (client as Record<string, (i: unknown, r?: unknown) => Promise<unknown>>)[key](input, rest),
            catch: (cause) => cause as AnyORPCError,
          });
        }),
  });

export const contractServiceLayer = <C extends RouterContract, S, Shape>(
  tag: Context.Key<S, Shape>,
  getClient: CarrierClient<C>,
): Layer.Layer<S> => Layer.succeed(tag, effectClient(getClient) as unknown as Shape);

// ─────────────────────────────────────────────────────────────────────────────
// Program server — a thin main any unit can boot with: the unit's router over
// node:http via oRPC's fetch handler, a /health endpoint, graceful shutdown.
// ─────────────────────────────────────────────────────────────────────────────

export interface ProgramSinks {
  /** usage events as stdout lines — the supervisor parses them from the pipe */
  readonly usage: { record(event: Record<string, unknown>): void };
  readonly log: (line: string) => void;
}

export const serveUnit = async (options: {
  router: unknown;
  unit: UnitRuntime;
  port: number;
  sinks: ProgramSinks;
}): Promise<{ close: () => Promise<void> }> => {
  const { RPCHandler } = await import("@orpc/server/fetch");
  const { createServer } = await import("node:http");
  const { Readable } = await import("node:stream");

  const handler = new RPCHandler(options.router as never);
  const startedAt = Date.now();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${options.port}`);
    try {
      if (url.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, uptimeMs: Date.now() - startedAt }));
        return;
      }

      const request = new Request(`http://127.0.0.1:${options.port}${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : (req as never),
        // @ts-expect-error undici duplex streaming body
        duplex: "half",
      });
      // the wire prefix ("/rpc") is a mount, not part of the procedure path —
      // strip it exactly as a host strips its mount before dispatching
      const rpcUrl = new URL(request.url);
      const stripped = rpcUrl.pathname.startsWith("/rpc/")
        ? rpcUrl.pathname.slice(4)
        : rpcUrl.pathname === "/rpc"
          ? "/"
          : rpcUrl.pathname;
      const dispatched = new Request(
        `http://127.0.0.1:${options.port}${stripped}${rpcUrl.search}`,
        request,
      );
      const feature = dispatched.headers.get("x-feature");
      const outcome = await handler.handle(dispatched, {
        context: {
          feature: feature && feature.length > 0 ? feature : null,
          usage: options.sinks.usage,
          log: options.sinks.log,
          "effect/context": options.unit.context,
        },
      });
      if (!outcome.matched) {
        options.sinks.log(`no procedure matched: ${dispatched.method} ${dispatched.url}`);
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "no such procedure" }));
        return;
      }
      const headers: Record<string, string> = {};
      outcome.response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      res.writeHead(outcome.response.status, headers);
      if (outcome.response.body) {
        Readable.fromWeb(outcome.response.body as never).pipe(res);
      } else {
        res.end();
      }
    } catch (error) {
      options.sinks.log(`request failed: ${String(error)}`);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "internal" }));
    }
  });

  await new Promise<void>((resolve) => server.listen(options.port, "127.0.0.1", resolve));
  options.sinks.log(`serving on http://127.0.0.1:${options.port}`);

  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};
