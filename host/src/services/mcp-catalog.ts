const CHARS_PER_TOKEN = 4;
const DESCRIPTION_PREVIEW_CHARS = 200;
const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 100;

export interface CatalogEntry {
  name: string;
  tokens: number;
  readOnly: boolean;
  description: string;
}

interface RegisteredToolLike {
  description?: string;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean } | undefined;
}

export interface CatalogSearchInput {
  query?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface CatalogSearchResult {
  totalTools: number;
  approxListTokens: number;
  matched: number;
  remaining: number;
  next: number | null;
  tools: Array<{
    name: string;
    tokens: number;
    readOnly: boolean;
    description: string;
  }>;
}

export const buildCatalogEntry = (name: string, tool: RegisteredToolLike): CatalogEntry => {
  const description = tool.description ?? "";
  const bytes = JSON.stringify({ name, description, inputSchema: tool.inputSchema ?? {} }).length;
  return {
    name,
    tokens: Math.ceil(bytes / CHARS_PER_TOKEN),
    readOnly: tool.annotations?.readOnlyHint === true,
    description,
  };
};

export const buildCatalog = (tools: Record<string, RegisteredToolLike>): CatalogEntry[] =>
  Object.entries(tools)
    .map(([name, tool]) => buildCatalogEntry(name, tool))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

const nameSegments = (name: string): string[] =>
  name
    .split(/[^a-zA-Z0-9]+/)
    .flatMap((segment) => segment.split(/(?<=[a-z0-9])(?=[A-Z])/))
    .map((segment) => segment.toLowerCase())
    .filter(Boolean);

const queryWords = (query: string): string[] =>
  query
    .split(/[^a-zA-Z0-9]+/)
    .map((word) => word.toLowerCase())
    .filter(Boolean);

export const scoreEntry = (entry: CatalogEntry, words: string[]): number => {
  if (words.length === 0) return 0;
  const segments = nameSegments(entry.name);
  const haystack = entry.name.toLowerCase();
  const description = entry.description.toLowerCase();
  let score = 0;
  for (const word of words) {
    if (segments.includes(word)) {
      score += 40;
    } else if (segments.some((segment) => segment.startsWith(word))) {
      score += 25;
    } else if (haystack.includes(word)) {
      score += 10;
    }
    if (description.includes(word)) score += 6;
  }
  return score;
};

export const approxCatalogListTokens = (catalog: CatalogEntry[]): number =>
  catalog.reduce((sum, entry) => sum + entry.tokens, 0);

export const searchCatalog = (
  catalog: CatalogEntry[],
  { query = "", limit, offset = 0 }: CatalogSearchInput,
): CatalogSearchResult => {
  const words = queryWords(query);
  const ranked = catalog
    .map((entry) => ({ entry, score: scoreEntry(entry, words) }))
    .filter((match) => words.length === 0 || match.score > 0)
    .sort((a, b) => b.score - a.score || (a.entry.name < b.entry.name ? -1 : 1));

  const pageSize = Math.min(Math.max(limit ?? DEFAULT_PAGE_LIMIT, 1), MAX_PAGE_LIMIT);
  const page = ranked.slice(offset, offset + pageSize);
  const next = offset + pageSize < ranked.length ? offset + pageSize : null;

  return {
    totalTools: catalog.length,
    approxListTokens: approxCatalogListTokens(catalog),
    matched: ranked.length,
    remaining: Math.max(0, ranked.length - offset - page.length),
    next,
    tools: page.map(({ entry }) => ({
      name: entry.name,
      tokens: entry.tokens,
      readOnly: entry.readOnly,
      description:
        entry.description.length > DESCRIPTION_PREVIEW_CHARS
          ? `${entry.description.slice(0, DESCRIPTION_PREVIEW_CHARS)}…`
          : entry.description,
    })),
  };
};
