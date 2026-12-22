import { Effect, Layer } from "effect";
import { compose, fetchRecord, module, sha256 } from "@every/standalone";
import { Search } from "@registry/alice__search";
import { Vault } from "@registry/alice__vault";
import { Ingestor, IngestorLive, runCompose } from "./app";
import { bootSearch } from "../modules/search/host";
import { serveRegistry } from "../registry/serve";
import { createStore, type RegistryStore } from "../registry/store";
import { CONTRACT_FINGERPRINT as SEARCH_FINGERPRINT } from "../modules/search/contract";
import { CONTRACT_FINGERPRINT as VAULT_FINGERPRINT } from "../modules/vault/contract";

const line = (text: string) => console.log(`  ${text}`);
const claim = (n: number, title: string) => console.log(`\n[${n}] ${title}`);

const describe = (error: unknown): string => {
  const e = error as { _tag?: string; reason?: string; expected?: string; served?: string; installed?: string; required?: string; dependency?: string };
  if (e._tag === "RegistryUntrusted") return `RegistryUntrusted — ${e.reason}`;
  if (e._tag === "ContractMismatch")
    return `ContractMismatch — expected ${e.expected?.slice(0, 16)}…, the host serves ${e.served?.slice(0, 16)}…, refused before first call`;
  if (e._tag === "CompatRefused")
    return `CompatRefused — installed ${e.dependency} ${e.installed} vs record ${e.required}, refused at compose`;
  return `${e._tag ?? "Error"}: ${(error as Error).message}`;
};

const populate = (store: RegistryStore, hostedUrl: string) => {
  const search = (version: string, compat: { effect: string; orpc: string }) => ({
    name: "search",
    version,
    publisher: "alice",
    contractHash: sha256(SEARCH_FINGERPRINT),
    provides: { tagIds: ["alice/search/Search"], rpc: true as const },
    requires: [],
    compat,
    placement: { hostedUrl, selfHost: false },
  });

  store.put(search("1.2.0", { effect: "^4.1.0", orpc: "^2.0.0-beta" }));
  store.put(search("1.2.1", { effect: "^4.1.0", orpc: "^2.0.0-beta" }));
  store.put(search("9.9.9", { effect: "^5.0.0", orpc: "^2.0.0-beta" }));
  store.put({
    name: "vault",
    version: "1.1.0",
    publisher: "alice",
    contractHash: sha256(VAULT_FINGERPRINT),
    provides: { tagIds: ["alice/vault/Vault"], rpc: true },
    requires: [],
    compat: { effect: "^4.1.0", orpc: "^2.0.0-beta" },
    placement: { selfHost: true },
    program: { entry: "src/modules/vault/main.ts" },
  });
};

const run = async () => {
  console.log("module-registry prototype — the wire tier, end to end\n");

  // ── the platform side: the publisher's deployment + the registry ──
  const searchHost = await bootSearch({ port: 4620 });
  line(`publisher deployment: search serving on ${searchHost.url}`);

  const registry = await serveRegistry({ store: createStore() });
  populate(registry.store, searchHost.url);
  line(`registry: ${registry.url} (the FastKV stand-in)`);

  // ── [1] host-free consumer composes a wire module and calls it through a tag ──
  claim(1, "host-free consumer composes a wire module and calls it through a tag");
  const app = await runCompose({ registryUrl: registry.url, vaultPort: 4621 });
  line(
    "compose() resolved ^1.2.0 → 1.2.1, verified the digest + compat, checked the contract hash, spawned the vault program",
  );
  const report = await Effect.runPromise(
    Effect.provide(
      Effect.gen(function* () {
        const ingestor = yield* Ingestor;
        return yield* ingestor.sync;
      }),
      Layer.provide(IngestorLive, app.layer),
    ),
  );
  line(
    `Ingestor.sync → queried=${report.queried} docs from alice/search, firstKey=${report.firstKey}, stored=${report.stored} in alice/vault`,
  );
  line(
    "yield* Search and yield* Vault — the remote modules occupy the local requirement channel",
  );

  // ── [2] a contract-declared error crosses the wire and is recovered typed ──
  claim(2, "contract-declared error over the wire, recovered typed (catchTag)");
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* app.tags.vault;
      return yield* vault.get({ key: "never-written" }).pipe(
        Effect.catchTag(
          "KEY_NOT_FOUND",
          (e) => Effect.succeed(`caught KEY_NOT_FOUND — ${e.message ?? "no message"}`),
        ),
        Effect.map((v) =>
          typeof v === "string" ? v : `unexpectedly read back: ${JSON.stringify(v)}`,
        ),
      );
    }).pipe(Effect.provide(app.layer)),
  );
  line(outcome);

  // ── [3] the database seam: the URL origin moves to composition ──
  claim(3, "database provided by the runner; a bind redirects it — module code unchanged");
  const bound = await compose({
    registryUrl: registry.url,
    modules: {
      vault: module("near://alice/vault")
        .pin("1.1.0")
        .program(Vault, {
          port: 4622,
          database: { url: "consumer-pool://vault_schema" },
        }),
    },
  });
  line("two placements of alice/vault: default store vs the consumer's bound pool");

  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* app.tags.vault;
      yield* vault.put({ key: "only-in-default", value: { note: "default store" } });
      line(`default placement wrote "only-in-default"`);
    }).pipe(Effect.provide(app.layer)),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* bound.tags.vault;
      yield* vault.put({ key: "only-in-bound", value: { note: "bound store" } });
      line(`bound placement wrote "only-in-bound"`);

      const foreign = yield* vault.get({ key: "only-in-default" }).pipe(
        Effect.catchTag("KEY_NOT_FOUND", () => Effect.succeed("KEY_NOT_FOUND (isolation holds)")),
      );
      line(`bound placement reads "only-in-default" → ${foreign}`);

      const own = yield* vault.get({ key: "only-in-bound" });
      line(`bound placement reads its own key → ${JSON.stringify(own.value)}`);
    }).pipe(Effect.provide(bound.layer)),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const vault = yield* app.tags.vault;
      const foreign = yield* vault.get({ key: "only-in-bound" }).pipe(
        Effect.catchTag("KEY_NOT_FOUND", () => Effect.succeed("KEY_NOT_FOUND (isolation holds)")),
      );
      line(`default placement reads "only-in-bound" → ${foreign}`);
    }).pipe(Effect.provide(app.layer)),
  );
  line(
    "same module code, same tag coordinate — the database followed the runner's decision, in compose config only",
  );

  // ── [4] the trust chain ──
  claim(4, "mutated records and mismatched contracts refuse loudly, before first call");
  registry.store.tamper("alice", "search", "1.2.0");
  try {
    await fetchRecord(registry.url, "near://alice/search", "1.2.0");
    line("FAILED: tampered record was accepted");
  } catch (error) {
    line(describe(error));
  }

  const evilHost = await bootSearch({ port: 4630, fingerprint: "search/contract@2" });
  try {
    await compose({
      registryUrl: registry.url,
      modules: {
        search: module("near://alice/search")
          .pin("1.2.1")
          .wire(Search, { url: evilHost.url }),
      },
    });
    line("FAILED: contract mismatch was accepted");
  } catch (error) {
    line(describe(error));
  }
  await evilHost.close();

  // ── [5] the compat gate ──
  claim(5, "effect-major skew refuses compose, naming both sides");
  try {
    await compose({
      registryUrl: registry.url,
      modules: {
        search: module("near://alice/search").pin("9.9.9").wire(Search),
      },
    });
    line("FAILED: skew accepted");
  } catch (error) {
    line(describe(error));
  }

  // ── [6] the type surface ──
  claim(6, "typed against generated @registry/* packages");
  line(
    "every call above is typed from @registry/alice__search and @registry/alice__vault — `pnpm typecheck` is the gate",
  );

  await app.close();
  await bound.close();
  await searchHost.close();
  await registry.close();

  console.log("\ntranscript complete.");
};

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
