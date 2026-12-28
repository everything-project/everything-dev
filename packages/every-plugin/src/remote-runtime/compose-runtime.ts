import { createInstance } from "@module-federation/enhanced/runtime";
import type { ModuleFederationRuntimePlugin } from "@module-federation/runtime-core";
import { Context, Effect, Layer } from "effect";
import { NodeError, wrapSharedProvisionCause } from "./errors";
import { installFetchHook, purgeInstanceRemotes } from "./instance-internals";
import { IntegritySpine } from "./integrity-spine";
import type { MfInstance } from "./node-spawner";
import type { SharedMapEntry } from "./remote-runtime";
import { SharedProvision } from "./shared-provision";
import { verifiedEntryLoader } from "./verified-entry";

/** One generation of the shared composition instance: the MF instance plus
 * the generation id its loads are cached under. A compose pins one session —
 * every module it loads executes inside this instance's share scope. */
export interface ComposeSession {
  readonly mf: MfInstance;
  readonly generation: number;
}

export interface ComposeRemoteSpec {
  readonly name: string;
  readonly entry: string;
}

export interface ComposeRuntimeInputs {
  /** The runtime core caches initialized containers keyed by the INSTANCE
   * name — a reused name collides a fresh generation into the retired
   * generation's containers. Instances are `<prefix>-g<generation>`, unique
   * per generation. */
  readonly instanceNamePrefix: string;
  /** The declared provision names the boot resolvability assert covers —
   * run before the first node spawn so a missing dependency fails the
   * build of the layer, never the first render. */
  readonly resolvableNames: readonly string[];
  /** The shared entries THIS process provides — the provider's loader table
   * stays with the provider; the seam owns only the shaping. A sync throw
   * here (a missing loader row) surfaces as a SharedProvisionError. */
  readonly sharedEntries: () => readonly SharedMapEntry[];
  /** Composition-event sink — the join/retire narration stays host-owned. */
  readonly onEvent?: (event: "join" | "retire", subject: string, detail: string) => void;
}

/**
 * The shared Module Federation composition runtime, swapped by generation —
 * the compose-plane port of the host's `instance.ts` semantics (ADR 0049,
 * amended by plan 124). All seven invariants move verbatim:
 *
 * 1. ONE instance per generation ⇒ ONE share scope per generation — core
 *    Router and plugin trees negotiate singletons in the same scope;
 *    separate instances mint separate React copies and a composed SSR tree
 *    that mixes them crashes with "Invalid hook call".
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
 *    generations into one tree.
 * 5. The shared set is provisioned AT INSTANCE CREATION from the process
 *    (invariant 7): containers receive the scope map by object identity at
 *    container init, so provision precedes and is visible to every
 *    container — the #1590 empty-scope race is unrepresentable, and no
 *    `initializeSharing` call (with its eager all-remotes cascade) is ever
 *    needed.
 * 6. The live instance and every retired generation die with the service's
 *    scope — the finalizer purges all remotes through the public
 *    `force: true` path so no retired container shadows a newer generation
 *    through MF's process-global slots (ground truth 9 of plan 124).
 * 7. The verified-fetch spine is installed on every generation instance at
 *    creation — pinned entry and chunk bytes are verified in the fetch
 *    pipeline and evaluated by MF's own loader (#1553).
 *
 * Adopted (plan 124, L1): the host's SSR composition wires this service with
 * its inputs — the UI shared provision, the event narration, the
 * resolvability set — in `host/src/services/federation/instance.ts`; the
 * instance-ownership machinery lives here and nowhere else.
 */
export class ComposeRemoteRuntime extends Context.Service<
  ComposeRemoteRuntime,
  {
    /** Atomically reconcile the desired remote entry set and return the
     * session to load through: first call creates the instance; unseen
     * remotes join in place; any changed entry retires the generation with
     * the full set; a remote absent from both `declared` and the request is
     * removed with the flip (#973); omissions without `declared` never
     * remove. */
    readonly ensureSession: (
      remotes: readonly ComposeRemoteSpec[],
      declared?: ReadonlySet<string>,
    ) => Effect.Effect<ComposeSession, NodeError>;
    /** Best effort on the runtime's public module cache — a failure only
     * leaves a stale module reused in dev. */
    readonly bypassModuleCache: (
      session: ComposeSession,
      remoteName: string,
    ) => Effect.Effect<void>;
    /** `name → version` of the provisioned shared map, frozen at layer
     * build — the process-truth side of container-vs-process compares. */
    readonly providedVersions: Readonly<Record<string, string>>;
    /** The verified-fetch spine every generation instance installs. */
    readonly spine: IntegritySpine["Service"];
  }
>()("every-remote/ComposeRemoteRuntime") {
  static readonly live = (inputs: ComposeRuntimeInputs) =>
    Layer.effect(
      ComposeRemoteRuntime,
      Effect.gen(function* () {
        const spine = yield* IntegritySpine;
        const provision = yield* SharedProvision;
        yield* provision.assertResolvable(inputs.resolvableNames);
        const entries = yield* Effect.try({
          try: () => inputs.sharedEntries(),
          catch: wrapSharedProvisionCause("ui"),
        });
        const { shared: uiShared, versions: providedVersions } =
          yield* provision.buildSharedMap(entries);

        let instance: MfInstance | null = null;
        let generation = 0;
        const registeredEntries = new Map<string, string>();
        let declaredNames: ReadonlySet<string> | null = null;
        const retired: MfInstance[] = [];

        const record = (event: "join" | "retire", subject: string, detail: string): void => {
          inputs.onEvent?.(event, subject, detail);
        };

        const createGeneration = (desired: Map<string, string>): MfInstance => {
          if (instance) {
            retired.push(instance);
            record("retire", `generation ${generation}`, "entry changed — retired");
          }
          generation++;
          record(
            "join",
            `generation ${generation}`,
            `${desired.size} remote(s): ${[...desired.keys()].join(", ")}`,
          );
          const entryPlugin: ModuleFederationRuntimePlugin = {
            name: "every-remote:verified-entry",
            loadEntry: verifiedEntryLoader(spine, (url) => spine.digestOf(url)),
          };
          instance = createInstance({
            name: `${inputs.instanceNamePrefix}-g${generation}`,
            remotes: [...desired.entries()].map(([name, entry]) => ({
              name,
              entry,
              alias: name,
            })),
            shared: uiShared,
            plugins: [entryPlugin],
          });
          installFetchHook(instance, spine.hookHandler);
          registeredEntries.clear();
          for (const [name, entry] of desired) registeredEntries.set(name, entry);
          return instance;
        };

        const reconcile = (
          remotes: readonly ComposeRemoteSpec[],
          declared?: ReadonlySet<string>,
        ): ComposeSession => {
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
              record("join", name, `joined in place @ ${entry}`);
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
            // Purge every remote's process-global slots, not just the changed
            // ones: containers surviving the swap through MF's global slots
            // stay initialized against the retired share scope, and the fresh
            // generation's tree mixes module copies (#1884).
            purgeInstanceRemotes(instance, [...registeredEntries.keys()]);
            const desired = new Map(registeredEntries);
            for (const { name, entry } of remotes) desired.set(name, entry);
            for (const name of removedNames) desired.delete(name);
            createGeneration(desired);
            for (const name of removedNames) {
              record("retire", name, "declared lineage dropped the source");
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

        return ComposeRemoteRuntime.of({
          ensureSession: (remotes, declared) =>
            Effect.try({
              try: () => reconcile(remotes, declared),
              catch: (cause): NodeError =>
                new NodeError({ node: inputs.instanceNamePrefix, cause }),
            }),
          bypassModuleCache: (session, remoteName) =>
            Effect.sync(() => {
              try {
                session.mf.moduleCache?.delete(remoteName);
              } catch {}
            }),
          providedVersions,
          spine,
        });
      }),
    ).pipe(Layer.provide(SharedProvision.layer));
}
