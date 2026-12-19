# 124 — MF-native dependency loading: the host provides SSR shares, one verified fetch, a declared image contract

Date: 2026-12-18
Status: Proposed (service design settled via design-it-twice; synthesis recorded below. Supersedes PRs #1789/#1790; cross-references issue #1060's MF-upgrade research.)

Depends on: ADR 0036 (three pin planes), ADR 0037 (tolerant shared singleton), ADR 0046 (verification spine), ADR 0049 (generation-scoped SSR composition), ADR 0070 (db shared runtime module — amended by this plan), ADR 0072 (building blocks), plan 110.

Supersedes: PR #1789 (verified-entry-bytes via a `loadEntry` fork) and PR #1790 (SSR react via externals). Both close unmerged; the issues they target (#1553, #1590) are fixed here.

## Context

Four defects, one root: the SSR compose instance never got the designed wiring.

1. **#1590 — the SSR share scope starts empty.** `shared-deps-spec.ts` names four consumers of the spec ("the rspack config factory, the rsbuild config factory, the runtime mf-config, and the host's shared pre-registration"). Three exist. The host's SSR compose instance passes only `{ name, remotes, plugins }` to `createInstance` — no `shared` — so remotes built as consumers (`import: false`, no bundled fallback) negotiate against an empty scope until the core-ui container happens to init first. The failure is `Cannot read properties of null (reading 'useContext')` in `renderToReadableStream`.
2. **#1553 — verify-then-refetch on both node loaders.** The SSR loader verifies the entry with an out-of-band fetch, then lets MF fetch the URL again and eval whatever arrives (TOCTOU). The every-plugin `entryIntegrityPlugin` uses the `loadEntry` hook to fetch+verify via `PinnedFetch` — then returns `undefined`, so MF re-fetches too. Same window, two implementations.
3. **Gate gaps.** `bos mf check`'s UI gate compares container-to-container and is not folded into the command's exit status; the only container-vs-process comparator (`auditReleaseComposition`) runs as a dev-boot advisory, never in smoke or production.
4. **The workaround load.** A full inventory (2026-12-18) counts **31 distinct workarounds** around dependency loading: the three-stage global-instance assembly (`getInstance`/`setGlobalFederationInstance` in three packages, init order load-bearing and undeclared), two `__everythingDev*` hook idempotency flags, the `Effect.cached` module-global instance, two private-API `removeRemote` mirrors, the `initializeSharing`-on-every-server-loadRemote footgun, the image keep-set derived from workspace globs instead of a declaration, and the rest itemized in the deletion map below.

## Ground truth (verified against the installed packages, 2026-12-18)

Findings 1–8 verified by reading `@module-federation/{sdk,runtime,runtime-core,enhanced}@2.9.5` and `@module-federation/node@2.7.55` dists plus the repo's callers; 9–10 verified against upstream source by [issue #1060's research](https://github.com/everything-project/everything-dev/issues/1060) (2026-11-29, runtime-core v2.9.2/v2.9.4).

1. **The declared `fetch` hook is the entry-bytes lever.** `loaderHook.fetch` is declared (`AsyncHook<…, false | void | Promise<Response>>`). On the node path, `sdk/dist/node.js` `lazyLoaderHookFetch` returns the hook's value when it is a `Response`, and `createScriptNode` does `res.text()` → `new vm.Script(...)` → `runInThisContext` — **MF itself evaluates exactly the bytes the hook returned**. No second fetch. The same hook covers ESM loads, manifest fetches (`SnapshotHandler`), and container chunk fetches (`@module-federation/node`'s `fetchAndRun`). The browser `<script>` path never consults it — browser SRI stays script-tag based (`html.ts` already renders `integrity=`/`crossorigin`). The public docs describe `fetch` with a manifest recipe; the node entry/chunk consumption is verified dist behavior of the same declared hook (2.9.5–2.9.7 unchanged in this path).
2. **The repo already implements this contract.** `installIntegrityFetchHook` (`packages/everything-dev/src/services/federation/service.ts`) hooks `loaderHook.lifecycle.fetch.on`, verifies SRI, and returns `new Response(verifiedBytes)` — entries *and* chunks — for the host's plugin-loading instance. `patchManifestFetchForSsrPublicPath` proves the Response-return contract on 2.9.5.
3. **`entryIntegrityPlugin` is the outlier.** It verifies in `loadEntry` (declared, but its contract is the evaluated *container*, not bytes) and returns `undefined` → MF re-fetches. `PinnedFetch.fetchVerified` already holds the verified bytes; they are discarded.
4. **Host-provided shared is a proven, twice-implemented pattern.** `registerAppSharedDeps` and the every-plugin runtime's `buildSharedConfig` both pass lib-backed `get` entries sourced from their own `import()` graphs. `createInstance` registers shared synchronously before any remote load; containers receive the host's `shareScopeMap` **by object identity** at container init (`runtime-core/dist/module/index.js:109,124`), so provision is visible to every container without any `initializeSharing` call.
5. **Strict singletons fail loud, container-vs-process.** `getRegisteredShare` (`utils/share.js:248-260`) throws when a singleton's negotiated version does not satisfy a consumer's `requiredVersion` under `strictVersion: true`. That is the version gate the externals approach discards.
6. **Footgun:** `initializeSharing("default")` under `version-first` eagerly loads the entry of *every registered remote* (`shared/index.js:319-322`). Provision does not need it; call it only where entry pre-warming is intended.
7. **MF has no native SRI** (zero `integrity` hits across the 2.9.5 dists; no `integrity` remote option; no per-instance `fetch` option — only the plugin hook). The platform's pin layer stays necessary and stays ours.
8. **Family skew:** `@module-federation/node` sits at 2.7.55 while the runtime is 2.9.5 (upstream latest 2.9.7 / node line 2.7.5x); its `runtimePlugin` is compiled *into* every plugin container and its `fetchAndRun` is what honors the fetch hook for chunks. Its version is load-bearing for the integrity posture and joins the shared-singleton audit.
9. **Retirement needs the global-slot purge.** Initialized containers live in MF's process-global registry keyed by `entryGlobalName` (`CurrentGlobal[entryGlobalName]`); `loadEntryNode`'s reuse-first check reads that slot *before* any fetch, with no URL comparison (the entry-promise slot is keyed `name:entry` per `getRemoteEntryUniqueKey`). A generation swap that only drops the old instance's reference would let the retired container shadow the new generation's verified load — the fetch hook would never fire, the pin would never be checked. The existing `removeInstanceRemotes` purge exists for exactly this.
10. **The purge has a public path — and the mirrors were already researched.** [Issue #1060](https://github.com/everything-project/everything-dev/issues/1060) verified against runtime-core source: **no public `unloadRemote`/`removeRemote` API exists in any 2.9.x** (#4379, #4180, #4824 all closed unmerged; `removeRemote` is still private, called only from `registerRemote(..., { force: true })`). That public `force: true` path performs exactly the cleanup our private mirrors delegate to — moduleInfo/manifest-cache deletes, the `CurrentGlobal[entryGlobalName]` container slot, the `globalLoading[name:entry]` entry slot, share-scope release, `__INSTANCES__` splice, and `moduleCache.delete`. Separately, **#5006 (in 2.9.1, already ≤ our pin) clears rejected remote-entry promises from `globalLoading`** — `purgeRemoteEntryCache`'s reason for existing is likely already dead upstream. The only public alternative, `resetFederationGlobalInfo()`, nukes everything (too broad).

## Decision

**Complete the designed wiring instead of forking around it.** Six moves:

1. **Upgrade MF to the current patch line first** (step 0): runtime/enhanced 2.9.5 → 2.9.7, node to its latest 2.7.x — a pin bump riding #1060's plan (mf check + dev/start regressions), executed *before* the refactor so the new surface is validated against the pin it will live on. Adopt the public `force: true` purge path (verified for slot-clearing parity at the bump) and delete `purgeRemoteEntryCache` after a forced-failed-entry repro confirms #5006 coverage. 2.9.5–2.9.7's layered-sharing work is noted but not load-bearing here.
2. **The SSR compose instance provides shared, at creation.** UI critical package-resolution entries (react, react-dom, @orpc/client, @orpc/contract, @tanstack/react-query, @tanstack/react-router, @lingui/core, @lingui/react) provisioned from the host process; `everything-dev/ui/*` subpath entries stay on the `/^everything-dev\//` external on the node plane (they remain shares for the browser plane); `sonner` stays tolerant (ADR 0037). The browser plane is untouched.
3. **Entry and chunk integrity ride the declared `fetch` hook on every node-plane instance**, one handler, with the ADR 0046 spine as the one SRI implementation. Mismatch **throws** — never a fabricated Response body (an error body is eval'd as JS and dies as a syntax error, masking the cause). A cache-warmer preserves fail-fast verification before `loadRemote` (decided: keep it).
4. **The host's runtime dependency needs become one declared contract** (`HOST_PROVIDED_DEPS`, derived from the spec — never hand-listed; discipline rules below) feeding five derivations: the shared-map builder, the boot resolvability assert, the image prune keep-set, the build probe, and the externals list.
5. **`everything-dev/db` is demoted from share to process external** (amends ADR 0070 — rationale below). The undeclared edge, the tsdown `neverBundle`, the custom resolveId plugin, and the loader-table row all die *now*, not at L1.
6. **No `loadEntry` forks, no npm-shared-dep externals, no upstream MF issue.** The declared hook suffices; ADR 0072's "no upstream work is required" stands (issue #1553's "durable fix likely needs MF support" is falsified by ground truth 1–2).

## Service architecture (design-it-twice synthesis)

Two candidate interfaces were designed in parallel and compared on depth, seam placement, and deletion power. **Adopted: Design A's seam interface (NodeSpawner/FederationNode) + Design B's process ownership, integrity spine, and compose-runtime placement.** The one place Design A was wrong is recorded because it drives a constraint: its "retire by reference-drop" claim fails against ground truth 9 — the compose plane keeps a retirement purge.

### The seam layer (future `every-remote`; lives in `packages/every-plugin/src/remote-runtime/` until L1)

**`IntegritySpine`** — the one verified-fetch pipeline. Process-wide.

```ts
export class IntegritySpine extends Context.Service<IntegritySpine, {
  /** Register (or supersede) the digest one URL must verify under.
   * URL-level, last-writer-wins (dev re-pins the same dev entry URL). */
  readonly pin: (url: string, digest: string) => Effect.Effect<void>;
  /** Fetch once, verify, cache the verified bytes. In-flight lookups share;
   * success TTLs 5 minutes, failure is not cached (re-probes next request) —
   * today's loader.ts policy, moved to its only owner. */
  readonly warm: (url: string, digest: string) => Effect.Effect<void, FetchAndCheckError>;
  /** The handler MF's declared `loaderHook.fetch` invokes. Pipeline:
   * manifest-document normalization (folds patchManifestFetchForSsrPublicPath)
   * → ledger pin → serve verified bytes from the cache (fetch+verify+write
   * on miss, bundle-cache last-known-good re-verified against the same pin
   * on mismatch) → `undefined` for unpinned URLs (MF fetches as before).
   * A verification failure THROWS — it must never become a Response body. */
  readonly hookHandler: (url: string, init?: RequestInit) => Promise<Response> | void;
}>()("every-remote/integrity/Spine") {}
```

`BundleCache` (read/write verified bytes) is an injected dependency — the production impl is everything-dev's bundle cache; the seam never reaches past the interface; `BundleCacheNone` is the standalone default. `PinnedFetch` stays the byte fetcher (gains an optional `init` so MF's request headers propagate).

**`SharedProvision` + the declared contract** — the spec's fourth consumer (see the contract-discipline section below for the single-source rules).

```ts
export class SharedProvision extends Context.Service<SharedProvision, {
  /** Build the shared map one plane PROVIDES: exact resolved versions
   * (never "*"/"latest" — loud), critical specs get shareConfigFor's strict
   * singleton, get() defers to the given loader (lazy — nothing imports at
   * map-build time). A declared name with no loader fails loud. */
  readonly buildSharedMap: (
    entries: readonly SharedMapEntry[],
  ) => Effect.Effect<Record<string, SharedProvideEntry>, SharedProvisionError>;
  /** The boot resolvability assert: every declared name require.resolve()s
   * from a cwd-anchored require. Runs BEFORE the first node spawn in the
   * process — a missing dependency fails the boot, never the first render. */
  readonly assertResolvable: (
    names: readonly string[],
  ) => Effect.Effect<void, SharedProvisionError>;
}>()("every-remote/SharedProvision") {}
```

Loader tables (`SharedLoaderTable`) stay with the process that provides them — the seam owns only the shape and the builder. The host's UI table (`host/src/services/federation/shared.ts`, literal specifiers) and every-plugin's core table (`runtime/core-loaders.ts`, moved out of the MF service) are Layer inputs.

**`NodeSpawner` / `FederationNode`** — the deep module. The ONLY `createInstance` call site in the platform.

```ts
export class NodeSpawner extends Context.Service<NodeSpawner, {
  /** Create one node-plane MF instance. Inside, in order:
   * createInstance({ name, remotes: [], shared }) → install spine.hookHandler
   * on loaderHook.lifecycle.fetch — exactly once, by construction (no
   * idempotency flag exists because there is no second installation path)
   * → return the handle. Never calls initializeSharing. */
  readonly spawn: (config: NodeConfig) => Effect.Effect<NodeHandle, NodeError>;
}>()("every-remote/NodeSpawner") {}

export interface NodeHandle {
  readonly name: string;
  /** `name → version` of the provisioned shared map, frozen at spawn —
   * the process-truth side of container-vs-process identity compares. */
  readonly providedVersions: Readonly<Record<string, string>>;
  /** Register one remote. Safe any time; MF registration is synchronous
   * and replaces a same-name entry. */
  readonly registerRemote: (remote: RemoteRegistration) => Effect.Effect<void, NodeError>;
  /** Load one expose through THIS node — this node's share scope, this
   * node's fetch hook serving pinned bytes. bypassModuleCache clears the
   * runtime's cached container for the specifier's remote (dev hot-reload's
   * one honest bypass). Errors: MF rejection, hook integrity throw,
   * strictVersion negotiation throw — all wrapped in NodeError. */
  readonly loadRemote: <T>(specifier: string, options?: {
    from?: "build" | "runtime";
    bypassModuleCache?: boolean;
  }) => Effect.Effect<T, NodeError>;
}
```

**`instance-internals.ts`** — `purgeInstanceRemotes(instance, names)`: implemented via the **public** `registerRemotes(…, { force: true })` path (ground truth 10), with the private `remoteHandler.removeRemote` mirror kept behind it as a documented fallback until slot-clearing parity is verified at the 2.9.7 bump. Used by compose retirement and plane finalizers.

### The process plane (every-plugin runtime)

**`ProcessFederation`** — one owner layer for the boot/plugin instance. The single module allowed to touch MF's global (guard test enforces).

```ts
export const ProcessFederationLive = (options: { appShared?: Record<string, SharedConfigInput> }) =>
  Layer.effect(ProcessFederation, Effect.gen(function* () {
    const spine = yield* IntegritySpine;
    const provision = yield* SharedProvision;
    yield* provision.assertResolvable(declaredCoreNames(options.appShared));
    // spawn-or-adopt keyed on THIS module's own state — never on MF's
    // mutable last-instance pointer (compose-plane createInstance calls
    // pollute it). Adoption never augments: the host passes its shared map
    // as a Layer input, so there is nothing to augment after the fact.
    // ONE setGlobalFederationInstance claim, here, because MF's node path
    // routes global entry/chunk state through the slot — embraced, confined,
    // guard-tested.
    const node = yield* acquireProcessNode({ spine, provision, appShared: options.appShared });
    yield* Effect.addFinalizer(() => releasePins(holder)); // pin holders released at scope death
    return ProcessFederation.of({ node });
  }));
```

**`ModuleFederationService` survives** (same tag id, reshaped) as the plugin-semantics façade over `ProcessFederation`'s node: pin bookkeeping (`remoteStates` → Layer closure, module-scope map dies), the #1550 refusal rules verbatim, container self-name resolution (memo in the closure), the shared-identity gate (moved from load-time to register-time), constructor extraction stays here (it is already here and tested). The plugin loader's candidate flow (register → load → fail → unregister → next candidate) keeps its shape — the total-state `reconcile` alternative was rejected because it makes the caller recompute desired sets for candidate fallback and leaks compose-plane policy (`declared`) into a universal interface.

### The compose plane (machinery moves INTO the seam)

**`ComposeRemoteRuntime`** (seam; `compose-runtime.ts`) — the port of `CompositionRuntime` with the three things the host instance never got: provision at creation, the spine hook, and the #1590 fix. All six ADR 0049 invariants move verbatim; the seventh is added.

```ts
export class ComposeRemoteRuntime extends Context.Service<ComposeRemoteRuntime, {
  /** Reconcile the desired remote entry set and return the session to load
   * through. Invariants (ADR 0049, amended):
   * 1. ONE node per generation ⇒ ONE share scope; the node is spawned with
   *    the UI shared map AT CREATION — provision precedes every container
   *    init (order-immune, #1590).
   * 2. An unseen remote joins the live node in place.
   * 3. Any CHANGED entry — or a name the declared lineage dropped — retires
   *    the generation: a NEW node (unique instance name) is spawned with the
   *    full desired set, and purgeInstanceRemotes clears the retired
   *    generation's global container slots (ground truth 9) so the retired
   *    container cannot shadow the new generation's verified load.
   * 4. In-flight sessions keep the node they pinned.
   * 5. Before returning a NEW session, every contributed entry pin is
   *    registered and every entry URL is warmed (fail-fast before any
   *    loadRemote; warm fills the spine cache, the hook serves it — the
   *    network sees one fetch).
   * 6. At scope death, every instance (live + retired) is purged.
   * 7. initializeSharing appears nowhere: provision at creation makes it
   *    unnecessary, and its eager cascade is never invoked. */
  readonly ensureSession: (
    remotes: readonly ComposeRemoteSpec[],
    declared?: ReadonlySet<string>,
  ) => Effect.Effect<CompositionSession, FederationError>;
  readonly bypassModuleCache: (session: CompositionSession, remoteName: string) => Effect.Effect<void>;
}>()("every-remote/ComposeRemoteRuntime") {}
```

Reconcile runs under one Semaphore (the swap is today synchronous, but warm-before-session is async — no await between check and mutate without the permit). Composition events become an injected callback (`recordCompositionEvent` stays host-owned); the plan-078 refusal ("an unverified SSR entry is not a pin") stays in the host's `loadRouterModule` wrapper — per-call policy, not plane policy. The host keeps `FederationLoader` as the SSR-plane load-cache policy (generation-keyed TTLs, retries, unwrap, negative caching) — `verifyIntegrity`, the integrity `Cache`, the `::` composite key, and `initializeShareScope` all die.

### Wiring consequences

- `host/src/services/plugins.ts` — `registerAppSharedDeps`' create-or-augment dance dies: the merged `mergeSharedMaps(...)` result becomes a `ProcessFederationLive({ appShared })` input. Its operator-facing resolvability error message moves into `assertResolvable`.
- `packages/everything-dev/src/services/federation/service.ts` — loses `getFederationInstance`, `registerRemote`, `loadRemoteModule`, `installIntegrityFetchHook`, `patchManifestFetchForSsrPublicPath`, and the module-global `mfInstance`; keeps only the genuinely unrelated compat/capability reports. `createPluginRuntime` forwards the runtime layer; standalone consumers default to `ProcessFederationLive()` with `BundleCacheNone`.
- `packages/every-plugin/src/runtime/services/module-federation.service.ts` — loses `createModuleFederationInstance` (`Effect.cached`), the global dance, the `entryIntegrityPlugin` `loadEntry` fork, `coreModuleLoaders` (→ `runtime/core-loaders.ts`); keeps and reshapes `ModuleFederationService`.
- `host/src/services/federation/instance.ts` — dies as a file; its semantics move to the seam's `compose-runtime.ts` (the generation-unique instance-name comment and the retire-purge comment move with them).
- `boot/host-module.ts` — reconciles `[{ name: "host", url }]` through its own `ProcessFederationLive()` (adoption keys on module state, so a shared process shares the instance).

## The dependency contract — one source, three scopes, five derivations

**`everything-dev/db` demoted (amends ADR 0070).** db is not a *federated* dependency: it is a **server-only process singleton by construction** (ADR 0044's one-directory-one-instance guarantee lives in the PGlite registry, not in share-scope negotiation). Negotiation buys nothing for it — there is nothing to negotiate (one framework-pinned version everywhere), and the share registration exists only so the provider's loader table can re-import what the container imports anyway. The process require cache IS the singleton mechanism, more directly than first-registration-wins. Demotion: remove db from `CORE_SHARED_DEPS`; plugin rspack builds add `everything-dev/db` to **externals** (the ui builds already ride `/^everything-dev\//` — the pattern is proven); container imports resolve from the host process by require cache — same instance, zero share machinery. The cycle dies **now, not at L1**: every-plugin stops importing `everything-dev/db` anywhere, so the tsdown `neverBundle` entry and the custom `every-plugin:keep-everything-dev-external` resolveId plugin delete, and ADR 0072's "latent reverse edge" note dissolves early. Skew coverage shifts from the shared-identity check to `pluginVersion` equality (`checkFederationCompat` already enforces exact equality for server remotes) plus the mf check/audit gates. Pre-conditions verified in step 5: `everything-dev/db` has no top-level await (require(esm) sync-load under Node 24 — the pattern `@orpc/*` already prove), and the boot assert covers it (resolvable from cwd).

The contract is **one module** (`shared-contract.ts` in the seam) deriving **three scopes** from the spec — never a second hand-list:

```ts
export const HOST_PROVIDED_DEPS = {
  /** Share-scope provision from the host process. core = CORE_SHARED_DEPS
   * (post-demotion: effect, zod, @orpc/*, every-plugin). */
  core: CORE_SHARED_DEPS,
  /** UI critical package-resolution shares (react, react-dom, @orpc/client,
   * @orpc/contract, @tanstack/react-query, @tanstack/react-router,
   * @lingui/core, @lingui/react). sonner excluded (tolerant, ADR 0037);
   * everything-dev/ui/* excluded here — browser-plane shares, node externals. */
  ui: UI_SHARED_DEPS.filter((d) => d.critical && d.resolution === "package"),
  /** Process externals: server-only singletons resolved by the require
   * cache, never negotiated. everything-dev/db (post-demotion) rides
   * everything-dev/* externals in every node build. */
  process: ["everything-dev/db"] as const,
} as const;
```

**Discipline rules (enforced, not aspirational):**
1. The **spec stays the single source of names and criticality**; the contract derives from it — the name strings `react`, `effect`, … appear in exactly one file (guard test greps for the names outside `shared-deps-spec.ts`).
2. **Every seam `import()` must be a contract name** (the dynamic-specifier guard test) — a loader table row cannot exist without a contract entry, and vice versa the contract cannot name something no table provides.
3. **All five derivations import the contract** — shared-map builder (both planes), `assertResolvable`, the prune keep-set seed (plus the `verifyRuntimeImports` gate), the build probe's externalized-name check, and the rspack/rsbuild externals assembly. No consumer hand-lists names.
4. **App scope stays authored** — config `shared:` blocks ride `mergeSharedMaps` into `ProcessFederationLive({ appShared })`; the contract owns static scopes only.
5. The **host workspace declares what it provides** in `host/package.json` (catalog versions) — the declaration is real at the package level, so dropping react from a workspace no longer silently unprovides SSR react (the prune fails instead).

## Error taxonomy and dep-change robustness

One tagged family for the whole plane, each with an operator remedy — errors fail **at the layer that owns the fact** (boot → registration → negotiation → load), never at render:

| Tag | Layer | Remedy text |
|---|---|---|
| `HostSharedUnresolvable` (SharedProvisionError) | boot assert | `"react" is declared provided but does not resolve from the host process — install it in the host workspace / check nodeLinker: hoisted` |
| `RemoteReconcileError("pin-conflict")` | registration | remote "X" is pinned differently by a live runtime in this process (sha384-…) — restart or release the other holder |
| `RemoteReconcileError("loaded-under-other-pin")` | registration | remote "X" already runs URL Y, not verified under this pin — redeploy or restart (#1550 semantics preserved) |
| `RemoteReconcileError("identity-skew")` | registration (moved earlier from load) | container manifest shared versions disagree with the runtime's provided map — redeploy the plugin against the framework release |
| `VerifiedBytesError("integrity-mismatch")` | load (hook) | URL does not match its pin (expected…, actual…) — the CDN copy changed; the config pin is the contract, republish or investigate |
| `VerifiedBytesError("origin-unreachable")` | load (hook) | origin unreachable for pinned URL — CDN/registry outage |
| `NodeError` (negotiation cause) | load | wraps MF's `getRegisteredShare` throw verbatim: shared singleton module react does not satisfy the requirement — **child older than root: upgrade the plugin; child newer: republish the image or downgrade the plugin** |

**Dep-change matrix — who catches what, at which layer:**

| Change | Caught by | When |
|---|---|---|
| child plugin built against older react than root provides | runtime `strictVersion` throw (ground truth 5) | first negotiation — named error, not `null.useContext` |
| child newer than root image | `SharedSingletonSkewError` (compose, container-to-container, hard at boot) + `bos mf check` | boot / mf check |
| server plugin skew | `pluginVersion` equality in `checkFederationCompat` (now also covers post-demotion db) | mf check (exit status once `ui.ok` folds in) |
| image missing a declared dep | prune `verifyRuntimeImports` + boot `assertResolvable` | image build / boot |
| pin bytes swapped at the CDN | `VerifiedBytesError` at the fetch hook | first load — fail closed |
| stale container from a retired generation | `purgeInstanceRemotes` on swap | never reachable |

Reasoning improves because every failure has one tag, one layer, one remedy — and the compose plane's `providedVersions` freezes the process truth at spawn, so container-vs-process compares are data, not archaeology.

## The every-remote seam — layout, rules, adoption timing

**Layout** (`packages/every-plugin/src/remote-runtime/` → `packages/every-remote/src/remote-runtime/` at L1):

| file | contents |
|---|---|
| `remote-runtime.ts` | `NodeHandle`, `NodeConfig`, `SharedProvideEntry`, `RemoteRegistration` types |
| `integrity-spine.ts` | `IntegritySpine` (ledger, verified cache, hookHandler) |
| `fetch-hook.ts` | manifest-document normalization (folded `patchManifestFetchForSsrPublicPath`) |
| `bundle-cache.ts` | the `BundleCache` interface (`BundleCacheNone`); production impl stays in everything-dev, injected |
| `shared-provision.ts` | `SharedProvision`, `buildSharedMap`, `assertResolvable` |
| `shared-contract.ts` | `HOST_PROVIDED_DEPS` (three scopes) + entry builders |
| `node-spawner.ts` | `NodeSpawner` (the one `createInstance` site) |
| `compose-runtime.ts` | `ComposeRemoteRuntimeLive` (host `instance.ts` semantics, moved) |
| `instance-internals.ts` | `purgeInstanceRemotes` (public force:true path, private mirror as fallback), `inferEntryType` |
| `errors.ts` | the tagged family + one `describeNodeError` renderer |

Rides to `every-remote` at L1 beside the plan-110 list (`integrity.ts`, `shared-deps-spec.ts`, `remote-entry.ts`, `version-manifest.ts`, `identity.ts`, `ui/manifest/**`, `build/**`, `dev/**`). The package export `every-plugin/remote-runtime` ships now so children compile against the future import path from day one.

**Dependency-direction rule:** the seam imports only `effect`, `@module-federation/*`, `node:*`, and sibling future-every-remote modules. Never `../runtime/*`, `../plugin`, `../types`, `../client`, `everything-dev/*`, or frontend peers. Loader tables live with providers, never in the seam.

**Guard tests** (`packages/every-plugin/tests/unit/remote-runtime-direction.test.ts`):
1. Static imports: every bare specifier matches the allowlist; every relative specifier resolves inside the seam or the enumerated sibling set.
2. Dynamic specifiers: every `import(...)` argument in the seam is a relative path or a name in the contract — the machine-checkable form of the tsdown exception; adding a share without a loader fails the build.
3. Global-owner rule: `getInstance(` and `setGlobalFederationInstance(` appear in exactly one file — the process-plane owner.
4. Name single-source: the shared-dep name strings appear outside `shared-deps-spec.ts` nowhere (post-demotion: `everything-dev/db` appears only as an external entry in the contract's `process` scope and the rspack/rsbuild external lists).

**Adoption timing — argued: NOT yet; seam now, package at L1.** The split is sequenced behind #1035/#348 because units migrate once; pulling one package early costs sync machinery, changesets, and release-manifest wiring on unsettled ground. The seam directory + guard tests deliver the same discipline at near-zero machinery cost, the `every-plugin/remote-runtime` export ships today so children compile against the future import path, and every seam file has a named destination in plan 110 — the move is a rename plus an exports flip. Skew tax is temporary and bounded (MF pinned); machinery cost isn't. **Verdict: build the seam now; adopt the package at plan 110 L1 unchanged.**

## Deletion map (31 workarounds inventoried 2026-12-18)

| Disposition | Count | Items |
|---|---|---|
| **Deleted directly by host-provides-shared** | 3 | the empty SSR shared map itself (A1, the gap); `registerAppSharedDeps`' create-or-augment dance (folds into `ProcessFederationLive({ appShared })`); the test-helper global juggling (E11) |
| **Deleted directly by fetch-hook integrity** | 5 | the `loadEntry` verify-then-discard fork (B1); the SSR loader's out-of-band verify + integrity `Cache` + `::` key + zero-TTL policy (B2 — moved to the spine, its owner); `patchManifestFetchForSsrPublicPath` as a separate hook (B3 — folds into `hookHandler`); both `__everythingDev*` flags (B4 — unrepresentable); the 500-Response error-text trick (error channel throws) |
| **Deleted directly by instance ownership** | 4 | the three-stage `getInstance`/`setGlobalFederationInstance` lottery (E1 — one owner, guard-tested); the `Effect.cached` module-global instance (layer memoization + finalizer); the every-plugin augment-by-side-effect path (A3); module-scope `remoteStates` (E2 — Layer closure; refusal semantics ported) |
| **Deleted by the db demotion (amends ADR 0070)** | 3 | the tsdown `neverBundle` + custom resolveId plugin (D1); the `everything-dev/db` loader-table row + KEEP (D2); the shared-scope registration machinery for db within the identity/audit surface |
| **Consolidated, mechanism stays** | 3 | the two private-API `removeRemote` mirrors → one `purgeInstanceRemotes` via the public `force: true` path (E3/E5 — private mirror only as verified fallback); `initializeSharing` on every server load (footgun deleted; provision at creation); `bypassModuleCache` plumbing (E6 — narrowed to the one dev bypass flag) |
| **Asserted-turned-contract** | 3 | `nodeLinker: hoisted` silently load-bearing (C2 — the boot assert makes it a checked invariant); hand-maintained catalog/override duplicates (C3 — derivations replace hand-lists); build-time `createRequire` walk fallbacks (C4 — resolver shrinks to a checked read of the declaration) |
| **Image contract derivation** | 2 | the prune keep-set from workspace globs (C1 — derives from the contract; `verifyRuntimeImports` stays as the gate); the subpath version probe fallback (C5 — the contract declares subpath versions) |
| **Own fix, sequenced (not this plan)** | 6 | the publicPath quirk pair (B5), `readPackageVersion` (C6), the descriptor data-URL evaluator (D3), the lazy-import cycle (D4), `FixMfDataUriPlugin` (D5), `remoteSelfNames` (D6), generation-unique instance names (D7 — keep), entry-type inference (D8) |
| **Keep as-is (recorded)** | 3 | `version-first` + dead fallback chunks (F2 — MF quirk, watch in the audit), the browser async boundary (F5 — the pattern this plan generalizes to node), the share-list documented omission (F1) |

`purgeRemoteEntryCache` is expected dead (#5006 landed 2.9.1 — ground truth 10); delete after a forced-failed-entry repro confirms, and repair its comment drift (says 2.9.4, catalog pins 2.9.5) in passing.

## Steps

0. **MF bump (rides issue #1060's plan).** runtime/enhanced → 2.9.7, node → latest 2.7.x; mf check + dev/start regression suites. Verify `force: true` slot-clearing parity (CurrentGlobal container slot + globalLoading `name:entry` slot) against the private mirror's behavior; verify #5006 auto-eviction with a forced-failed-entry repro; delete `purgeRemoteEntryCache` if confirmed.
1. **Seam skeleton + guard tests.** Create `src/remote-runtime/` with the type surface, `errors.ts`, `IntegritySpine` (port `installIntegrityFetchHook`'s body verbatim; fold manifest normalization; throw on mismatch), `SharedProvision` + the three-scope contract, `NodeSpawner`, `instance-internals.ts`. Land the four guard tests before anything depends on the layout. Ship the `every-plugin/remote-runtime` export.
2. **db demotion (amends ADR 0070).** Remove db from `CORE_SHARED_DEPS`; externals gain `everything-dev/db` in plugin rspack builds; delete the tsdown `neverBundle` + resolveId plugin and the loader-table row; verify no-TLA require(esm) resolution and the boot assert covering it; update the shared-identity expected map and `checkFederationCompat`'s coverage notes.
3. **Host provides SSR shared (closes #1590).** `ComposeRemoteRuntime` (seam) with UI provision at creation; host `instance.ts` becomes a thin consumer; `host/src/services/federation/shared.ts` holds the UI loader table; `host/package.json` declares the UI provide list (catalog versions); `assertResolvable` runs at layer construction.
4. **One verified fetch (closes #1553).** every-plugin: `entryIntegrityPlugin` rewritten as spine-hook installation at `ProcessFederation` spawn (pin → verified `Response`; no pin → `undefined`; failure → throw); pin bookkeeping moves to the façade's Layer closure. Host: the SSR loader's verify-cache flow dies; `ensureSession` registers pins and warms entry URLs before returning a new session; `FederationLoader` slims to load-cache policy.
5. **Instance ownership.** `ProcessFederationLive` becomes the one global owner (guard test green); `everything-dev`'s federation service loses instance management; `registerAppSharedDeps` folds into the layer input; the orchestrator reconciles through its own layer.
6. **Gates.** Fold `ui.ok` into `bos mf check`'s exit status; run `auditReleaseComposition`'s container-vs-process comparator as a production boot/smoke gate; the two-sided build probe (no `dist/ssr` chunk embeds react; every externalized name resolves from a cwd-anchored require — the assert's logic at build time); `@module-federation/node` joins the version audit; the prune script derives its keep-set from the contract and asserts every declared name resolves from the pruned tree.
7. **Docs.** Amend ADR 0036 (node-plane singleton bytes come from the digest-pinned image via host-provided shares; enforcement = runtime strictVersion + audit-as-gate + fetch-hook integrity; "singleton bytes ship inside SRI-pinned bundles" stays true for the browser plane), amend ADR 0070 (db is a process external, not a share — the process-singleton guarantee moves to the require cache; the undeclared edge dissolves), amend ADR 0049 (invariant 7: provision at creation precedes every container init; `initializeSharing` is a deliberate-prewarm tool, never reflexive), amend ADR 0046 (the spine's fetch is consumed by the instance's declared fetch hook — verify feeds the loader, never a side-channel), update the `shared-deps-spec.ts` header (four consumers, now actually four).
8. **Sequence with ADR 0072.** The seam rides to `every-remote` at L1 unchanged; the compose machinery arriving there early makes ADR 0072 L2 ("the standalone runtime accepts an entryIntegrity pin") a parameter, not a project.

## Tests — remove, consolidate, enforce, write

**Remove/reshape (the machinery they pinned is gone):**
- `host/tests/integration/federation-cache.test.ts` — the verify-order/cache-reuse/failure-eviction assertions around the out-of-band integrity Cache reshape into warm-then-serve assertions against the spine (same properties: fail-fast, non-negative-caching, one network fetch); the mock-signature assertions (two-arg `fetchVerifiedEntryText`) die with the side-channel.
- `host/tests/integration/ssr-federation-error.test.ts` — the verify-failure path becomes a hook-rejection path; the mock renames to the spine's fetch seam.
- `packages/everything-dev/tests/unit/mf-integrity-fallback.test.ts` + `federation-integrity.test.ts` — the `installIntegrityFetchHook` behavior suite **consolidates** into the spine's unit tests (one pipeline: unpinned pass-through, pinned verify, last-known-good, throw-on-mismatch); the standalone hook function no longer exists to test.
- `packages/everything-dev/tests/unit/integrity.test.ts` — `fetchVerifiedEntryText` tests shrink to what remains of the spine's byte fetcher; the SSR-loader-specific cases move to the spine.
- `host/tests/unit/federation-instance.test.ts` — `instance.ts` semantics move to the seam; the suite moves to `compose-runtime` tests (same invariants, new home).
- `host/tests/unit/plugins-shared-registration.test.ts` — the create-or-augment dance is gone; reshapes to `ProcessFederationLive({ appShared })` provision assertions (one instance, provisioned at creation, app-shared merged).
- `packages/every-plugin/tests/unit/runtime-shared-loader.test.ts` — `coreModuleLoaders` moves to `runtime/core-loaders.ts`; the suite follows the move (post-demotion, the db row's tests die with the row).
- `packages/everything-dev/tests/unit/remote-entry.test.ts` — `purgeRemoteEntryCache` tests delete if the #5006 repro confirms the scrub is dead; `remote-entry-readiness/retry` (every-plugin) keep — dev machinery, untouched.

**Consolidate:**
- Shared-dep naming/criticality tests: `shared-deps-spec.test.ts` (every-plugin) + `mf-catalog-pin.test.ts` (everything-dev) gain the contract-derivation assertions (three scopes ⊆/⊇ spec, exclusions named, single-source grep) — one suite owns the contract, the others import its fixtures.
- The strict-singleton skew tests: `host/tests/unit/shared-singleton-skew.test.ts` (compose boot guard) and the mf-check UI-gate tests consolidate their assertion fixtures against the new negotiation-time strictVersion errors (same guarantees, earlier layer).

**Enforce (new guard/regression tests — the matrix):**
- `remote-runtime-direction.test.ts` — the four guard rules (imports, dynamic specifiers ⊆ contract, global-owner uniqueness, name single-source).
- Swap tests, both planes (fixture tampering server): swapped copy never runs; fetch count stays 1.
- Provision order-immunity (compose): consumer container loads first and renders; inverse failure is the named negotiation error.
- strictVersion loudness: skew surfaces as `NodeError.cause` with both versions named.
- Hook isolation: two nodes, one process — pins never cross.
- Generation swap incl. **global-slot purge** (the ground-truth-9 regression: retired container cannot shadow the new generation).
- Pin-contradiction refusals (#1550) + identity-skew at register-time.
- Prune keep-set derivation + declared-name resolvability from the pruned tree.
- `bos mf check` exit-status test once `ui.ok` folds in.

**Keep (untouched duties, re-homed imports at most):** `ssr-generation-swap`, `ui-compose*`, `ssr-gate-table`/`ssr-build-request-gate`, `remote-candidates`, `ui-mf-build`, `fix-mf-data-uri-plugin`, `check-federation-compat`, `remote-keys`, `remote-build-cache`, `remote-config-resolution`, `ui-remote`.

## Risks

- **Instance-scoped hook delivery** — both in-repo proofs of the fetch-hook Response contract ran with the global also set. The hook-isolation test de-risks; if it ever fails, re-pointing MF's global per active node is contained to `NodeSpawner.spawn`.
- **Cache-first serving** — the bundle cache joins the correctness path (serving requires the cached bytes to satisfy the same pin, so corruption cannot serve wrong bytes); disk IO on the hot path is the cost.
- **Warm-per-compose** — first compose after a swap pays verify latency for its entry set (parallelized); the spine's 5-minute verified cache still dedupes within a generation.
- **db demotion** — requires the no-TLA require(esm) check and the boot assert before the share removal lands; the fallback (keep the share until L1's inversion) is a one-commit revert.
- **`force: true` parity** — the public purge path must clear the same slots the private mirror clears; verified at the bump, private mirror kept behind it until then.
- **`@module-federation/node` 2.7.55** — its `fetchAndRun` is part of the integrity chain; pinned via catalog, now audited.
- **Wide-but-mechanical moves** — the guard tests land first so the direction is proven before anything depends on it.
