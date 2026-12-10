import { Effect, Result } from "effect";
import { DEV_ENTRY_FILENAME } from "../build/artifact-names";
import { MF_MANIFEST_FILENAME } from "../ui/manifest/contract";
import { RemoteCandidatesExhausted } from "./errors";

export type RemoteCandidates = readonly [string, ...string[]];

export function remoteCandidates(url: string): RemoteCandidates {
  if (/\.(?:js|json)$/.test(url.replace(/[?#].*$/, ""))) return [url];
  const base = url.replace(/\/+$/, "");
  return [`${base}/${MF_MANIFEST_FILENAME}`, `${base}/${DEV_ENTRY_FILENAME}`];
}

export const firstLoadable = Effect.fn("firstLoadable")(function* <A, E>(
  candidates: RemoteCandidates,
  attempt: (url: string) => Effect.Effect<A, E>,
) {
  if (candidates.length === 1) return yield* attempt(candidates[0]);
  const failures: E[] = [];
  for (const url of candidates) {
    const result = yield* Effect.result(attempt(url));
    if (Result.isSuccess(result)) return result.success;
    failures.push(result.failure);
  }
  return yield* new RemoteCandidatesExhausted({
    candidates,
    causes: failures,
    cause: failures.at(-1),
  });
});
