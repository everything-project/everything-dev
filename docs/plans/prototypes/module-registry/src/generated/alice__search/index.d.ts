import type { Effect } from "effect";
import type { ModuleTag } from "@every/standalone";

/**
 * Generated from `near://alice/search@1.2.0`'s contract by the registry
 * train. The shape below is the compiled contract's public face — payloads,
 * error union, and all — pinned by the record's digest chain.
 */

export interface SearchDoc {
  readonly id: string;
  readonly title: string;
  readonly score: number;
}

export interface SearchQuotaExceeded {
  readonly _tag: "QUOTA_EXCEEDED";
  readonly message?: string;
}

export interface SearchService {
  readonly query: (input: {
    q: string;
    limit?: number;
  }) => Effect.Effect<SearchDoc[], SearchQuotaExceeded>;
  readonly stats: () => Effect.Effect<{ docs: number }, never>;
}

/** The registry coordinate — the tag's runtime identity. */
export declare const tagId: "alice/search/Search";

export declare const Search: ModuleTag<SearchService>;
