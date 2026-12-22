import { Context, Data, Effect, Layer } from "effect";

export class QuotaExceeded extends Data.TaggedError("QUOTA_EXCEEDED")<{
  readonly used: number;
  readonly limit: number;
}> {}

interface Doc {
  readonly id: string;
  readonly title: string;
  readonly score: number;
}

export class SearchIndex extends Context.Service<
  SearchIndex,
  {
    readonly query: (input: { q: string; limit: number }) => Effect.Effect<Doc[], QuotaExceeded>;
    readonly stats: Effect.Effect<{ docs: number }>;
  }
>()("alice/search/SearchIndex") {}

const CORPUS: Doc[] = [
  { id: "invoice-2024-001", title: "Invoice: platform subscription", score: 0.98 },
  { id: "invoice-2024-002", title: "Invoice: hosting overage", score: 0.91 },
  { id: "doc-adr-0078", title: "ADR 0078 — the plugin contract v-next", score: 0.87 },
  { id: "doc-plan-118", title: "Plan 118 — managed effect units", score: 0.83 },
  { id: "doc-registry-wire", title: "ADR 0040 — the registry wire cutover", score: 0.79 },
];

const QUERY_BUDGET = 4;

export const SearchIndexLive = Layer.effect(
  SearchIndex,
  Effect.gen(function* () {
    let used = 0;
    return {
      query: (input: { q: string; limit: number }) =>
        Effect.gen(function* () {
          used += 1;
          if (used > QUERY_BUDGET) {
            return yield* Effect.fail(new QuotaExceeded({ used, limit: QUERY_BUDGET }));
          }
          const needle = input.q.toLowerCase();
          return CORPUS.filter(
            (doc) =>
              doc.title.toLowerCase().includes(needle) ||
              doc.id.toLowerCase().includes(needle),
          ).slice(0, input.limit);
        }),
      stats: Effect.succeed({ docs: CORPUS.length }),
    };
  }),
);
