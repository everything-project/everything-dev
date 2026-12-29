import {
  latestUrlFor,
  type NetworkId,
  type RegistryClientShape,
  type RegistryListResult,
} from "./client";
import { compositionRefOf } from "./keys";

interface RegistrySearchRow {
  key: string;
  ref: string;
  title: string | null;
  digest: string | null;
  description: string | null;
  category: string | null;
  tags: string[];
  manifestRecordUrl: string | null;
}

interface RegistrySearchInput {
  q?: string;
  category?: string;
  limit?: number;
  cursor?: number;
  networks?: NetworkId[];
  registry?: string;
}

interface RegistrySearchResult {
  rows: RegistrySearchRow[];
  total: number;
  nextCursor: number | null;
}

const SEARCH_INDEX_PREFIX = "index/";
const SEARCH_FAN_OUT = 8;
const SEARCH_DEFAULT_LIMIT = 20;
const SEARCH_MAX_LIMIT = 100;

const DEFAULT_SEARCH_NETWORKS: NetworkId[] = ["mainnet", "testnet"];

interface DiscoveredApp {
  accountId: string;
  gatewayId: string;
}

function parseIndexKey(key: string): DiscoveredApp | null {
  const match = key.match(/^index\/([^/]+)\/([^/]+)\.json$/);
  return match?.[1] && match[2] ? { accountId: match[1], gatewayId: match[2] } : null;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = Array.from({ length: items.length });
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      const item = items[index]!;
      try {
        results[index] = { status: "fulfilled", value: await worker(item) };
      } catch {
        results[index] = { status: "rejected", reason: null };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function readTags(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === "string" && tag !== "")
    : [];
}

function toRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export async function searchRegistry(
  client: RegistryClientShape,
  input: RegistrySearchInput,
): Promise<RegistrySearchResult> {
  const networks = input.networks ?? DEFAULT_SEARCH_NETWORKS;
  const discovered: DiscoveredApp[] = [];
  const seen = new Set<string>();
  for (const network of networks) {
    let pageToken: string | undefined;
    for (;;) {
      const page: RegistryListResult = await client.list({
        keyPrefix: SEARCH_INDEX_PREFIX,
        limit: 200,
        network,
        ...(pageToken ? { pageToken } : {}),
      });
      for (const entry of page.entries) {
        const parsed = parseIndexKey(entry.key);
        if (!parsed) continue;
        const id = `${parsed.accountId}/${parsed.gatewayId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        discovered.push(parsed);
      }
      if (!page.pageToken) break;
      pageToken = page.pageToken;
    }
  }
  discovered.sort(compareApp);

  const settled = await mapWithConcurrency(discovered, SEARCH_FAN_OUT, async (app) => {
    return { app, row: await describeApp(client, app, input.registry) };
  });
  const rows: RegistrySearchRow[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled" && result.value.row) {
      rows.push(result.value.row);
    }
  }

  const query = input.q?.trim().toLowerCase();
  const category = input.category?.trim().toLowerCase();
  const filtered = rows.filter((row) => {
    if (category && (row.category ?? "").toLowerCase() !== category) return false;
    if (!query) return true;
    const haystack = [row.key, row.title, row.description, ...(row.tags ?? [])]
      .filter((part): part is string => typeof part === "string")
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });

  const limit = Math.min(Math.max(input.limit ?? SEARCH_DEFAULT_LIMIT, 1), SEARCH_MAX_LIMIT);
  const offset = Math.max(input.cursor ?? 0, 0);
  const page = filtered.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  return {
    rows: page,
    total: filtered.length,
    nextCursor: nextOffset < filtered.length ? nextOffset : null,
  };
}

async function describeApp(
  client: RegistryClientShape,
  app: DiscoveredApp,
  registry?: string,
): Promise<RegistrySearchRow | null> {
  const ref = compositionRefOf({ accountId: app.accountId, gatewayId: app.gatewayId });
  const tagRecord = toRecord(await client.readOrNull<unknown>({ kind: "manifest", ref }));
  const digest = readString(tagRecord?.manifestRecord);
  const metadata = toRecord(await client.readOrNull<unknown>({ kind: "appMetadata", ref }));
  const record = digest
    ? toRecord(await client.readOrNull<unknown>({ kind: "manifestRecord", ref, digest }))
    : null;
  const listingRecord = toRecord(record?.listing);
  const description = readString(listingRecord?.description) ?? readString(metadata?.description);
  const title = readString(metadata?.title);
  if (!title && !description && !digest) return null;
  const tags =
    readTags(listingRecord?.tags).length > 0
      ? readTags(listingRecord?.tags)
      : readTags(metadata?.tags);
  return {
    key: `${app.accountId}/${app.gatewayId}`,
    ref: `bos://${app.accountId}/${app.gatewayId}`,
    title,
    digest,
    description,
    category: readString(listingRecord?.category) ?? readString(metadata?.category),
    tags,
    manifestRecordUrl: digest
      ? latestUrlFor({ kind: "manifestRecord", ref, digest }, { registry })
      : null,
  };
}

function compareApp(a: DiscoveredApp, b: DiscoveredApp): number {
  return `${a.accountId}/${a.gatewayId}`.localeCompare(`${b.accountId}/${b.gatewayId}`);
}
