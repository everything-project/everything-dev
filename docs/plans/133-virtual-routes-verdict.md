# Plan 133 verdict — generator-native composed routes via `virtualRouteConfig`

**Date**: 2027-01-01 · **Commit under test**: the spike implementation on
`advisor/133-virtual-routes-spike` · **Pinned toolchain**: `@tanstack/router-plugin`
1.168.48 / `@tanstack/router-generator` (vendored `src/` read directly)

## Verdict: GO — with one mount-parenting follow-up before the widening is deleted

The premise survived. `virtualRouteConfig` replaces file scanning wholesale, but a
`physical` subtree node re-includes the core routes dir, so one virtual config composes
both — measured, not assumed:

## Evidence

1. **Isolated generator run (the decisive experiment).** A scratch fixture — `__root.tsx`,
   `index.tsx`, one stub `__composed.gen/auth_login.gen.tsx` declaring
   `createFileRoute('/login')({})`, config = `{type:'root', file:'__root.tsx', children:
   [{type:'physical', directory:'.', pathPrefix:''}, {type:'route', path:'/login',
   file:'__composed.gen/auth_login.gen.tsx'}]}` — generated a single `routeTree.gen.ts`
   containing **both** `/` (from the physical subtree) and `/login` (from the virtual
   node). No patching, no markers. The initial attempt failed with `EISDIR` because the
   virtual root's `file` must point at a real file (`__root.tsx`) — the generator reads
   it as the root route.

2. **Real repo build green under `BOS_VIRTUAL_ROUTES=1`.** The core ui build train
   completes with the spike on: the emitter (`packages/every-plugin/src/build/ui/virtual-composed-routes.ts`)
   wrote 38 stub files and `routeTree.gen.ts`'s type unions carry the composed literal
   paths (`"/settings"`, `"/settings/api-keys"`, …) natively.

3. **Two conflicts found and fixed** (both in this spike, documented for the follow-up):
   - The physical scan ignores by **basename** (`d.name`), not path — so the stub
     pattern had to be `\.gen\.tsx$` (basename-matchable), not a dir-anchored one.
   - The platform's own `generateUiManifest` runs a **second** generator instance over
     the same routes dir; without the same ignore it collided with the stubs
     (`/gen/gen` × 38). Its ignore is now spike-gated too (`ui/manifest/generator.ts`).

4. **The poll-guard problem is structurally solved.** The virtual config lives in the
   router plugin's own options — every regeneration the plugin performs includes the
   composed routes by construction. There is nothing to defend, so
   `route-tree-guard.ts` has no reason to exist once the widening is deleted.

## The decision point (plan step 3), measured

Virtual nodes enter the tree **value** with the stub's component — a bare
`createFileRoute('/login')({})`. Differences vs the types-only widening, in the
**core-only fallback tree** (the serving tree still comes from `constructTree`):

| Aspect | Widening (today) | Native virtual (spike) |
|---|---|---|
| Type unions / `to=` autocomplete | ✅ | ✅ (parity, measured in the real build) |
| Fallback when a plugin bundle is absent | 404 (no node) | node exists, empty component → blank render, 200 status |
| Mount guard in the fallback tree | widener parents composed routes to the mount layouts (`AuthenticatedRoute`) | flat virtual nodes are root children — **mount guards not inherited** |
| Fragility | anchor matching against generator output layout + 1s poll guard | documented config option; stable |

## Follow-up plan (the GO condition)

Delete the widening + guard **only after** the stub emitter upgrades the stubs:

1. Nest virtual route nodes under their mount layouts (children of a layout node that
   references the same `_authenticated`/`_public` files — or `children` on a `route`
   node with the mount's path), so mount guards hold in the fallback tree.
2. Give stubs `beforeLoad: () => { throw notFound() }` semantics (framework-generated,
   so ADR 0008 §3 stays intact — plugins still never construct route objects).
3. Then delete `route-tree-composed.ts`, `route-tree-guard.ts`, the widening call in
   `composition-map.ts`, and their tests (~650 LOC + 2 test suites + the poll loop),
   and remove the spike gate.

## STOP-condition check

The plan's STOP #1 ("virtual config replaces filesystem scanning instead of augmenting
it") did **not** fire: the `physical` subtree node type is the augmentation mechanism at
the pinned version. STOP #2 (forking `TanStackRouterRspack`) never came close — config
options only.
