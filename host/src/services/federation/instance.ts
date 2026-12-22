import { createInstance } from "@module-federation/enhanced/runtime";
import { Context, Effect, Layer } from "effect";
import {
  IntegritySpine,
  installFetchHook,
  purgeInstanceRemotes,
  SharedProvision,
  uiShareEntries,
  verifiedEntryLoader,
} from "every-plugin/remote-runtime";
import { recordCompositionEvent } from "../composition-events";
import { HostServerError } from "../errors";
import { ssrProvidedSharedNames, UI_SHARED_LOADERS } from "./shared";

export type ModuleFederationInstance = ReturnType<typeof createInstance>;

/** One generation of the shared composition instance: the MF instance plus
 * the generation id its loads are cached under. A compose pins one session —
 * every module it loads executes inside this instance's share scope. */
export interface CompositionSession {
  readonly mf: ModuleFederationInstance;
  readonly generation: number;
}

/**
 * Drop the runtime's cached container module for one remote — the dev
 * hot-reload / integrity-bump bypass. Best effort on the runtime's public
 * module cache; a failure only leaves a stale module reused in dev.
 */
function bypassInstanceModuleCache(mf: ModuleFederationInstance, remoteName: string): void {
  try {
    mf.moduleCache?.delete(remoteName);
  } catch {}
}

/**
 * The shared Module Federation composition instance, swapped by generation.
 *
 * Invariants (ADR 0049, amended by plan 124):
 *
 * 1. ONE instance per generation ⇒ ONE share scope per generation — core
 *    Router and plugin trees negotiate singletons (react, react-dom,
 *    @tanstack/*) in the same scope; separate instances mint separate React
 *    copies and a composed SSR tree that mixes them crashes with "Invalid
 *    hook call".
 * 2. Registering a remote NEVER seen before joins the live instance in
 *    place — its container initializes on first load inside the shared
 *    scope; already-loaded modules are untouched.
 * 3. An ENTRY CHANGE for an already-registered remote retires the whole
 *    generation: the runtime reuses an initialized container for the remote
 *    name no matter what the registration says, so the only honest swap is a
 *    fresh instance carrying the full desired entry set. In-flight composes
 *    keep the session they pinned (resolved modules stay valid); the next
 *    compose opens on the new generation — shadow-flip, no drain.
 * 4. A compose pins ONE session and every load inside it executes through
 *    that session's instance — a rebuild landing mid-compose cannot mix two
 *    generations into one tree; the mixed tree would only surface as a
 *    render-time crash after the 200 already started.
 * 5. The UI shared set is provisioned AT INSTANCE CREATION from the host
 *    process (invariant 7, plan 124): containers receive the scope map by
 *    object identity at container init, so provision precedes and is visible
 *    to every container — the #1590 empty-scope race is unrepresentable, and
 *    no `initializeSharing` call (with its eager all-remotes cascade) is
 *    ever needed.
 * 6. The live instance and every retired generation die with the service's
 *    scope — the finalizer purges all remotes through the public
 *    `force: true` path so no retired container shadows a newer generation
 *    through MF's process-global slots (ground truth 9 of plan 124).
 * 7. The verified-fetch spine is installed on every generation instance at
 *    creation — pinned entry and chunk bytes are verified in the fetch
 *    pipeline and evaluated by MF's own loader (#1553).
 */
export class CompositionRuntime extends Context.Service<
  CompositionRuntime,
  {
    /** Atomically reconcile the desired remote entry set and return the
     * session to load through: first call creates the instance; unseen
     * remotes join in place; any changed entry retires the generation with
     * the full set; a remote absent from both `declared` and the request is
     * removed with the flip (#973); omissions without `declared` never remove. */
    readonly ensureRemotes: (
      remotes: { name: string; entry: string }[],
      declared?: ReadonlySet<string>,
    ) => CompositionSession;
    readonly bypassModuleCache: (session: CompositionSession, remoteName: string) => void;
    /** The verified-fetch spine this runtime's generation instances install —
     * the loader's pin+warm path shares it (one ledger, one cache). */
    readonly spine: IntegritySpine["Service"];
    /** `name → version` of the provisioned UI shared map, frozen at layer
     * build (stamped in served bundles, resolved in dev) — the
     * container-vs-process comparator's process truth. */
    readonly providedVersions: Readonly<Record<string, string>>;
  }
>()("host/services/federation/CompositionRuntime") {
  static readonly layer = Layer.effect(
    CompositionRuntime,
    Effect.gen(function* () {
      const spine = yield* IntegritySpine;
      const provision = yield* SharedProvision;
      yield* provision
        .assertResolvable(ssrProvidedSharedNames)
        .pipe(Effect.mapError((cause) => new HostServerError({ cause })));
      // uiShareEntries throws sync — route the failure through the typed channel.
      const uiShared = yield* Effect.try({
        try: () => uiShareEntries(UI_SHARED_LOADERS),
        catch: (cause) => new HostServerError({ cause }),
      }).pipe(
        Effect.flatMap((entries) =>
          provision
            .buildSharedMap(entries)
            .pipe(Effect.mapError((cause) => new HostServerError({ cause }))),
        ),
      );

      let instance: ModuleFederationInstance | null = null;
      let generation = 0;
      const registeredEntries = new Map<string, string>();
      let declaredNames: ReadonlySet<string> | null = null;
      const retired: ModuleFederationInstance[] = [];

      const createGeneration = (entries: Map<string, string>) => {
        if (instance) {
          retired.push(instance);
          recordCompositionEvent("retire", `generation ${generation}`, "entry changed — retired");
        }
        generation++;
        recordCompositionEvent(
          "join",
          `generation ${generation}`,
          `${entries.size} remote(s): ${[...entries.keys()].join(", ")}`,
        );
        // The runtime core caches initialized containers keyed by the
        // INSTANCE name — a reused name collides a fresh generation into the
        // retired generation's containers (the Router load served boot-era
        // bytes through a brand-new instance). Unique per generation.
        instance = createInstance({
          name: `host-ssr-compose-g${generation}`,
          remotes: [...entries.entries()].map(([name, entry]) => ({
            name,
            entry,
            alias: name,
          })),
          shared: uiShared,
          plugins: [
            {
              name: "every-remote:verified-entry",
              loadEntry: verifiedEntryLoader(spine, (url) => spine.digestOf(url)),
            } as never,
          ],
        });
        installFetchHook(instance, spine.hookHandler);
        registeredEntries.clear();
        for (const [name, entry] of entries) registeredEntries.set(name, entry);
        return instance;
      };

      const ensureRemotes = (
        remotes: { name: string; entry: string }[],
        declared?: ReadonlySet<string>,
      ): CompositionSession => {
        if (!instance) {
          createGeneration(new Map(remotes.map((remote) => [remote.name, remote.entry])));
          if (declared) declaredNames = declared;
          return { mf: instance!, generation };
        }
        const changedNames: string[] = [];
        for (const { name, entry } of remotes) {
          const registered = registeredEntries.get(name);
          if (registered === entry) continue;
          if (registered === undefined) {
            instance.registerRemotes([{ name, entry, alias: name }]);
            registeredEntries.set(name, entry);
            recordCompositionEvent("join", name, `joined in place @ ${entry}`);
            continue;
          }
          changedNames.push(name);
        }
        const removedNames =
          declared === undefined
            ? []
            : [...(declaredNames ?? [])].filter(
                (name) =>
                  !declared.has(name) &&
                  registeredEntries.has(name) &&
                  !remotes.some((remote) => remote.name === name),
              );
        if (changedNames.length > 0 || removedNames.length > 0) {
          // Retire through the runtime's own removal for the changed remotes:
          // the initialized container lives in the GLOBAL federation registry
          // (CurrentGlobal[entryGlobalName] + globalLoading[name:entry]) that
          // outlives any instance — only removeRemote clears those slots
          // (runtime-core remote/index.js). Leaving the old instance live
          // pinned the global slot and every new-generation load executed the
          // retired container's bytes.
          purgeInstanceRemotes(instance, [...changedNames, ...removedNames]);
          const desired = new Map(registeredEntries);
          for (const { name, entry } of remotes) desired.set(name, entry);
          for (const name of removedNames) desired.delete(name);
          createGeneration(desired);
          for (const name of removedNames) {
            recordCompositionEvent("retire", name, "declared lineage dropped the source");
          }
        }
        if (declared) declaredNames = declared;
        return { mf: instance!, generation };
      };

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          const all = instance ? [...retired, instance] : [...retired];
          for (const dead of all) purgeInstanceRemotes(dead);
          instance = null;
          retired.length = 0;
          registeredEntries.clear();
          declaredNames = null;
        }),
      );

      return CompositionRuntime.of({
        ensureRemotes,
        bypassModuleCache: (session, remoteName) =>
          bypassInstanceModuleCache(session.mf, remoteName),
        spine,
        providedVersions: Object.fromEntries(
          Object.entries(uiShared).map(([name, entry]) => [name, entry.version]),
        ),
      });
    }),
  ).pipe(Layer.provide(SharedProvision.layer));
}
