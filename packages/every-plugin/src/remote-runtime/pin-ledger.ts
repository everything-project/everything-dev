import { Effect } from "effect";

/**
 * The pin ledger the verified-fetch pipeline consults: which URL must
 * verify under which digest. Production adapters include the deploy flow's
 * IntegrityRegistry (chunk + entry pins) and the memory ledger the
 * plugin-runtime plane pins through `registerRemote`; tests script their
 * own. `unpin` drops one URL — the unpinned-registration path. `digestOf`
 * is a synchronous read (both implementations are in-memory maps).
 */
export interface PinLedgerService {
  readonly pin: (url: string, digest: string) => Effect.Effect<void>;
  readonly unpin: (url: string) => Effect.Effect<void>;
  readonly digestOf: (url: string) => string | undefined;
}

/** The in-memory ledger — the plugin-runtime plane's default and the test
 * fixture. */
export const PinLedgerMemoryLive = (): PinLedgerService => {
  const ledger = new Map<string, string>();
  return {
    pin: (url, digest) =>
      Effect.sync(() => {
        ledger.set(url, digest);
      }),
    unpin: (url) =>
      Effect.sync(() => {
        ledger.delete(url);
      }),
    digestOf: (url) => ledger.get(url),
  };
};
