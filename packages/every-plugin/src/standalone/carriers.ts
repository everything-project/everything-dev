import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Effect } from "effect";
import { ContractMismatch, WireInternal } from "./errors";
import { sha256 } from "./record";

export const CONTRACT_JSON_PATH = "/contract.json";

export const wireClient = (
  baseUrl: string,
  opts: {
    readonly expectedContractHash: string;
    readonly apiKey?: string;
  },
): Effect.Effect<unknown, ContractMismatch | WireInternal> =>
  Effect.gen(function* () {
    const headers: Record<string, string> = {};
    if (opts.apiKey) headers["x-api-key"] = opts.apiKey;

    const res = yield* Effect.tryPromise({
      try: () => fetch(`${baseUrl}${CONTRACT_JSON_PATH}`, { headers }),
      catch: (cause) => new WireInternal({ cause }),
    });
    if (!res.ok) {
      return yield* new ContractMismatch({
        url: baseUrl,
        expected: opts.expectedContractHash,
        served: `unreachable (status ${res.status})`,
      });
    }
    const served = yield* Effect.tryPromise({
      try: async () => sha256(await res.text()),
      catch: (cause) => new WireInternal({ cause }),
    });
    if (served !== opts.expectedContractHash) {
      return yield* new ContractMismatch({
        url: baseUrl,
        expected: opts.expectedContractHash,
        served,
      });
    }

    return createORPCClient(
      new RPCLink({
        origin: baseUrl,
        url: "/rpc",
        headers,
      }),
    );
  });
