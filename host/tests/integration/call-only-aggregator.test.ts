import { os, type RouterClient } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { Effect } from "effect";
import { CallOnlyError } from "every-plugin/client";
import type { RuntimePluginConfig } from "everything-dev/types";
import { describe, expect, it } from "vitest";
import { createRpcPluginClient } from "../../src/services/rpc-plugin";

const inventoryRouter = (ids: string[]) => ({
  list: os.handler(() => ids.map((id) => ({ id }))),
});
type InventoryClient = RouterClient<ReturnType<typeof inventoryRouter>>;

interface Target {
  origin: string;
  handler: RPCHandler<Record<never, never>>;
  down: boolean;
}

const target = (name: string, ids: string[]): Target => ({
  origin: `https://${name}.example`,
  handler: new RPCHandler(inventoryRouter(ids)),
  down: false,
});

const network = (targets: Target[]) => async (input: string, init?: RequestInit) => {
  const reached = targets.find((t) => input.startsWith(t.origin));
  if (!reached || reached.down) throw new TypeError("fetch failed");
  const { response } = await reached.handler.handle(new Request(input, init), {
    prefix: "/api/rpc/inventory",
  });
  return response ?? new Response("not found", { status: 404 });
};

const attach = (key: string, to: Target, fetchImpl: ReturnType<typeof network>) => {
  const entry: RuntimePluginConfig = {
    name: key,
    url: to.origin,
    entry: "",
    source: "remote",
    proxy: to.origin,
    targetKey: "inventory",
  };
  return Effect.runPromise(createRpcPluginClient(key, entry, { fetch: fetchImpl })).then(
    (rpc) => rpc.createClient() as InventoryClient,
  );
};

const aggregate = async (targets: [Target, Target]) => {
  const fetchImpl = network(targets);
  const [storeA, storeB] = await Promise.all([
    attach("storeA", targets[0], fetchImpl),
    attach("storeB", targets[1], fetchImpl),
  ]);
  return Promise.allSettled([storeA.list(), storeB.list()]);
};

describe("an aggregator over two call-only attachments (#1498)", () => {
  it("reads a typed list from both targets", async () => {
    const [a, b] = await aggregate([target("storeA", ["a1"]), target("storeB", ["b1", "b2"])]);

    expect(a).toEqual({ status: "fulfilled", value: [{ id: "a1" }] });
    expect(b).toEqual({ status: "fulfilled", value: [{ id: "b1" }, { id: "b2" }] });
  });

  it("isolates a target that is down: the other still answers, and the failure is named", async () => {
    const storeB = target("storeB", ["b1"]);
    storeB.down = true;

    const [a, b] = await aggregate([target("storeA", ["a1"]), storeB]);

    expect(a).toEqual({ status: "fulfilled", value: [{ id: "a1" }] });
    expect(b.status).toBe("rejected");
    const failure = (b as PromiseRejectedResult).reason;
    expect(failure).toBeInstanceOf(CallOnlyError);
    expect(failure).toMatchObject({ reason: "unreachable", key: "storeB", origin: storeB.origin });
  });
});
