import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { ORPCError, os, type RouterClient } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CallOnlyError, callOnlyInterceptor } from "../../src/client";

const origin = "https://store.example";
const target = { origin, key: "storeA" };

const router = {
  list: os.handler(() => [{ id: "a" }]),
  missing: os
    .errors({ NOT_FOUND: { data: z.object({ id: z.string() }) } })
    .handler(({ errors }) => {
      throw errors.NOT_FOUND({ data: { id: "a" } });
    }),
  slow: os.input(z.object({})).handler(() => new Promise(() => {})),
};
const handler = new RPCHandler(router);

const serveRpc = async (request: Request): Promise<Response> => {
  const { response } = await handler.handle(request, { prefix: "/api/rpc/inventory" });
  return response ?? new Response("not found", { status: 404 });
};

const clientOver = (fetchImpl: (request: Request) => Promise<Response>) =>
  createORPCClient<RouterClient<typeof router>>(
    new RPCLink({
      origin,
      url: "/api/rpc/inventory",
      fetch: (url, init) => fetchImpl(new Request(url, init)),
      interceptors: [callOnlyInterceptor(target)],
    }),
  );

const inFlight = new Set<Request>();
const untilAborted = (request: Request) =>
  new Promise<Response>((_, reject) => {
    inFlight.add(request);
    const abort = () => {
      inFlight.delete(request);
      reject(request.signal.reason);
    };
    if (request.signal.aborted) abort();
    request.signal.addEventListener("abort", abort);
  });

const failureOf = (call: Promise<unknown>) =>
  call.then(
    () => {
      throw new Error("expected the call to fail");
    },
    (error: unknown) => error as CallOnlyError,
  );

describe("callOnlyInterceptor", () => {
  it("passes a successful call through", async () => {
    expect(await clientOver(serveRpc).list()).toEqual([{ id: "a" }]);
  });

  it("passes an error the contract declares through as the same oRPC error", async () => {
    const error = await failureOf(clientOver(serveRpc).missing());

    expect(error).toBeInstanceOf(ORPCError);
    expect(error).not.toBeInstanceOf(CallOnlyError);
    expect(error).toMatchObject({
      code: "NOT_FOUND",
      data: { id: "a" },
      defined: true,
    });
  });

  it("reports a non-oRPC error response as http with its status, naming the call", async () => {
    const error = await failureOf(
      clientOver(async () => new Response("<html>gone</html>", { status: 502 })).list(),
    );

    expect(error).toBeInstanceOf(CallOnlyError);
    expect(error).toMatchObject({ reason: "http", status: 502, procedure: "list" });
    expect(error.message).toBe(`storeA.list at ${origin} failed: http 502`);
  });

  it.each([
    ["a malformed RPC payload", '{"json":1,"meta":"bad"}'],
    ["unparsable JSON", "{not json"],
  ])("reports a successful response carrying %s as decode", async (_, body) => {
    const error = await failureOf(
      clientOver(
        async () =>
          new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
      ).list(),
    );

    expect(error).toMatchObject({ reason: "decode", procedure: "list" });
  });

  it("reports a failed fetch as unreachable", async () => {
    const error = await failureOf(
      clientOver(async () => {
        throw new TypeError("fetch failed");
      }).list(),
    );

    expect(error).toMatchObject({ reason: "unreachable", procedure: "list" });
    expect(error.cause).toBeInstanceOf(TypeError);
  });

  it("reports an expired caller deadline as timeout", async () => {
    const error = await failureOf(
      clientOver(untilAborted).slow({}, { signal: AbortSignal.timeout(10) }),
    );

    expect(error).toMatchObject({ reason: "timeout", procedure: "slow" });
  });

  it("passes the caller's own abort through untouched", async () => {
    const controller = new AbortController();
    const call = clientOver(untilAborted).slow({}, { signal: controller.signal });
    controller.abort();

    const error = await failureOf(call);

    expect(error).not.toBeInstanceOf(CallOnlyError);
    expect((error as unknown as Error).name).toBe("AbortError");
  });
});
