import type { BosConfigInput } from "../../types";

export interface RegistryKeyEntriesInput {
  readonly bosConfig: BosConfigInput;
  readonly account: string;
  readonly gateway: string;
  readonly network?: "mainnet" | "testnet";
  readonly registryUrl: string;
  readonly publishedAt: string;
}

export async function collectRegistryKeyEntries(
  _input: RegistryKeyEntriesInput,
): Promise<Record<string, string | null>> {
  return {};
}
