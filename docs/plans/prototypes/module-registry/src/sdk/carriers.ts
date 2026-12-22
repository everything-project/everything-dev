import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { ContractMismatch } from "./lift";

/**
 * The wire carrier — a typed client over a served module contract. Connect
 * verifies the served contract hash against the record's pin before the
 * client exists, so "what you compiled against" is checked to be "what serves
 * you" — the ADR 0046 spine's edge, before first call.
 */
export const wireClient = async (
  baseUrl: string,
  opts: {
    expectedContractHash: string;
    apiKey?: string;
  },
): Promise<unknown> => {
  const headers: Record<string, string> = {};
  if (opts.apiKey) headers["x-api-key"] = opts.apiKey;

  const res = await fetch(`${baseUrl}/contract-hash`, { headers });
  if (!res.ok) {
    throw new ContractMismatch({
      url: baseUrl,
      expected: opts.expectedContractHash,
      served: `unreachable (status ${res.status})`,
    });
  }
  const served = ((await res.json()) as { hash: string }).hash;
  if (served !== opts.expectedContractHash) {
    throw new ContractMismatch({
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
};
