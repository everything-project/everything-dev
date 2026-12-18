import type { Effect } from "effect";
import type { NodeError } from "./errors";

/**
 * The handler MF's declared `loaderHook.fetch` invokes on the node path.
 * Returning a `Response` makes MF evaluate exactly those bytes with its own
 * `vm.Script` loader (entries, ESM modules, manifests, and container chunks
 * via `@module-federation/node`'s `fetchAndRun`); returning `void` lets MF
 * fetch the URL as before. The browser `<script>` path never consults it.
 */
export type FetchHookHandler = (url: string, init?: RequestInit) => Promise<Response> | undefined;

export interface SharedProvideEntry {
  readonly version: string;
  readonly shareScope: string;
  readonly shareConfig: {
    readonly singleton: boolean;
    readonly requiredVersion: string | false;
    readonly strictVersion: boolean;
    readonly eager: boolean;
  };
  readonly get: () => Promise<() => unknown>;
}

export type SharedLoaderTable = { readonly [name: string]: () => Promise<unknown> };

export interface SharedMapEntry {
  readonly name: string;
  readonly version: string;
  readonly shareConfig: SharedProvideEntry["shareConfig"];
  readonly load: () => Promise<unknown>;
}

export interface RemoteRegistration {
  readonly name: string;
  readonly entry: string;
  readonly type?: "manifest" | "script";
}

export interface NodeConfig {
  readonly name: string;
  /**
   * Provisioned AT CREATION: registration is synchronous inside
   * `createInstance`, before any remote load, and containers receive the
   * scope map by object identity at container init — provision precedes and
   * is visible to every container without any `initializeSharing` call.
   */
  readonly shared?: Record<string, SharedProvideEntry>;
}

export interface NodeLoadOptions {
  readonly from?: "build" | "runtime";
  readonly bypassModuleCache?: boolean;
}

export interface NodeHandle {
  readonly name: string;
  /** `name → version` of the provisioned shared map, frozen at spawn — the
   * process-truth side of container-vs-process identity compares. */
  readonly providedVersions: Readonly<Record<string, string>>;
  /** Register one remote. Safe any time — MF registration is synchronous
   * and replaces a same-name entry. */
  readonly registerRemote: (remote: RemoteRegistration) => Effect.Effect<void, NodeError>;
  /** Load one expose through THIS node — this node's share scope, this
   * node's fetch hook serving pinned bytes. Errors: MF rejection, hook
   * integrity rejection, strictVersion negotiation throw — all wrapped in
   * `NodeError`. */
  readonly loadRemote: <T>(
    specifier: string,
    options?: NodeLoadOptions,
  ) => Effect.Effect<T, NodeError>;
}
