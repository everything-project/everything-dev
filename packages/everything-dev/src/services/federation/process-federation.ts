import { createInstance } from "@module-federation/enhanced/runtime";
import { setGlobalFederationInstance } from "@module-federation/runtime-core";
import { Context, Effect, Layer } from "effect";
import {
  type IntegritySpine,
  installFetchHook,
  makeStandaloneSpine,
} from "every-plugin/remote-runtime";
import { isManifestDocumentUrl } from "every-plugin/ui/manifest/contract";
import { bundleCacheService } from "../registry/bundle-cache";

type FederationInstance = ReturnType<typeof createInstance>;

let processInstance: FederationInstance | null = null;

/**
 * The boot plane's spine — self-provisioned so the instance this layer owns
 * ALWAYS carries the fetch hook, in every mode, before anything else runs
 * (the START plane's boot loads the host module before the plugin runtime
 * exists; without the hook, the manifest snapshot composes relative entry
 * URLs and MF's node path prefixes the blind `https:` — the DNS-death the
 * normalization exists to prevent). A wrapper's registry-backed spine chains
 * AFTER this one (MF's hook: first non-undefined result wins — this spine
 * passes unpinned URLs through, so the registry-backed pins verify).
 */
let bootSpine: IntegritySpine["Service"] | null = null;

/**
 * Spawn-or-adopt keyed on THIS module's own state, never on MF's mutable
 * last-instance pointer (the compose plane's `createInstance` calls pollute
 * that pointer; adopting whatever it holds would graft the boot plane onto a
 * foreign generation). The ONE `setGlobalFederationInstance` claim on this
 * plane, here — MF's node path routes global entry/chunk state through the
 * slot, and the boot plane's `loadRemote` is what the orchestrator's host
 * load rides; embraced, confined, guard-tested (the direction guard counts
 * exactly one claimant file platform-wide).
 */
export function getFederationInstance(): FederationInstance {
  if (!processInstance) {
    const instance = createInstance({
      name: "host",
      remotes: [],
    }) as FederationInstance | null;
    if (!instance) {
      throw new Error(
        "Module Federation's createInstance returned no instance — the runtime core failed to initialize, so the boot plane cannot own its instance",
      );
    }
    bootSpine = makeStandaloneSpine({ cache: bundleCacheService });
    installFetchHook(instance, bootSpine.hookHandler);
    processInstance = instance;
    setGlobalFederationInstance(processInstance as never);
  }
  return processInstance;
}

const inferType = (entry: string, declared?: "manifest" | "script"): "manifest" | "script" => {
  if (declared) return declared;
  if (isManifestDocumentUrl(entry)) return "manifest";
  if (/\/remoteEntry(\.[a-f0-9]{8,})?\.js$/.test(entry)) return "script";
  return typeof window === "undefined" ? "script" : "manifest";
};

/**
 * The boot/process plane's one-owner federation layer (plan 124's
 * `ProcessFederationLive`): the named layer that owns this process's MF
 * instance — creation keyed on module-own state, the fetch hook installed at
 * creation, and the single `setGlobalFederationInstance` claim. Its node
 * methods are what remote-boot consumers reconcile through (boot/host-module
 * registers and loads the host module here, never against MF globals).
 */
export class ProcessFederation extends Context.Service<
  ProcessFederation,
  {
    /** Register one remote on the owned instance. MF registration is
     * synchronous and replaces a same-name entry. */
    readonly registerRemote: (remote: {
      readonly name: string;
      readonly entry: string;
      readonly type?: "manifest" | "script";
    }) => Effect.Effect<void>;
    /** Load one expose through the owned instance — its share scope, its
     * fetch hook serving pinned bytes. */
    readonly loadRemote: <T>(
      specifier: string,
      options?: { loadFactory?: boolean; from?: "build" | "runtime" },
    ) => Effect.Effect<T, Error>;
  }
>()("everything-dev/federation/ProcessFederation") {}

export const ProcessFederationLive = Layer.effect(
  ProcessFederation,
  Effect.sync(() => {
    const loadRemote = <T>(
      specifier: string,
      options?: { loadFactory?: boolean; from?: "build" | "runtime" },
    ): Effect.Effect<T, Error> =>
      Effect.tryPromise({
        try: async () => {
          const mod = await getFederationInstance().loadRemote<T>(specifier, options as never);
          if (!mod) {
            throw new Error(`Failed to load remote module: ${specifier}`);
          }
          return mod;
        },
        catch: (cause): Error => (cause instanceof Error ? cause : new Error(String(cause))),
      });

    return ProcessFederation.of({
      registerRemote: (remote) =>
        Effect.sync(() => {
          getFederationInstance().registerRemotes([
            {
              name: remote.name,
              entry: remote.entry,
              type: inferType(remote.entry, remote.type),
            },
          ]);
        }),
      loadRemote,
    });
  }),
);
