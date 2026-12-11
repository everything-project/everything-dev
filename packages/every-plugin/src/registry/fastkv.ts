import { keyPathOf, parseCompositionRef, type RegistryKey } from "./keys";

export type NetworkId = "mainnet" | "testnet";

const FASTKV_TESTNET_URL = "https://kv.test.fastnear.com";
const FASTKV_MAINNET_URL = "https://kv.main.fastnear.com";

/** The network a signing account publishes on — the account suffix is the
 * network. One function; nothing else may derive a base URL. */
export function networkIdForAccount(accountId: string): NetworkId {
  return accountId.endsWith(".testnet") ? "testnet" : "mainnet";
}

export function registryBaseUrlForNetwork(network: NetworkId): string {
  return network === "testnet" ? FASTKV_TESTNET_URL : FASTKV_MAINNET_URL;
}

export function fastKvUrl(
  key: RegistryKey,
  surface: "latest" | "history",
  namespace: string,
): string {
  const { accountId } = parseCompositionRef(key.ref);
  const base = registryBaseUrlForNetwork(networkIdForAccount(accountId));
  return `${base}/v0/${surface}/${encodeURIComponent(namespace)}/${encodeURIComponent(accountId)}/${encodeURIComponent(keyPathOf(key))}`;
}
