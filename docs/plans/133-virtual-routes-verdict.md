# Plan 133 verdict — generator-native composed routes via `virtualRouteConfig`

**Date**: 2027-01-01 · **Verdict revision**: 2 (supersedes the provisional GO)
**Final verdict: NO-GO — the widening stays.** The mechanism works, but the
generator cannot express the widening's type surface through a virtual config:
virtual node paths do not participate in pathless-layout resolution, so the
composed routes lose their mount-parented keys. Capabilities are not the same,
which is the operator's bar for adopting them ("same or better — same type
LSP").

## What was measured

1. **The mechanism itself works.** A virtual config whose children are a
   `physical` subtree (the core routes dir) plus one `route` node per composed
   path generates a single `routeTree.gen.ts` containing both — proven isolated
   and in the real build (38 stubs, green `pnpm run build ui` under
   `BOS_VIRTUAL_ROUTES=1`). Two integration fixes were found and recorded:
   the physical scan ignores by basename (stub pattern must be `\.gen\.tsx$`),
   and the platform's own `generateUiManifest` runs a second generator instance
   over the same dir that needs the same ignore.
2. **The fallback semantics differ.** Virtual nodes enter the tree value with
   the stub's (empty) component: a plugin path whose bundle is absent renders a
   blank page with a 200, where the widening's value-free nodes keep the
   documented core-only 404. Stubs could throw `notFound()` in `beforeLoad`,
   but that only fixes the fallback, not (3).
3. **The decisive failure — mount parenting / type LSP.** The widening parents
   each composed node onto its mount layout (`getParentRoute: () =>
   AuthenticatedRoute`) and keys the interfaces by the mount-stripped full path
   (`"/settings"` in `FileRoutesByFullPath`, `FileRoutesByTo`, and the
   `FileRouteTypes` unions). Tested directly: a virtual `route` node with path
   `_authenticated/settings` is treated as a **literal path** — the generated
   interfaces carry `"/_authenticated/settings"`, the node is a root child
   (not parented under the `/_authenticated` layout), and the `to` union is
   polluted with pathless-prefixed paths. Pathless-layout resolution comes only
   from file/directory structure; virtual node paths don't get it.
   Mount-parenting via a `layout` node would need the same file the physical
   subtree already mounts → duplicate-path conflict. Mirroring the entire core
   routes tree as shims to make the stub scan self-contained would replace the
   file scanner — more machinery and fragility than the 275-LOC widening it
   exists to delete.

## Outcome

- The spike implementation is **reverted** on this branch; the widening
  (`route-tree-composed.ts`) and the route-tree guard stay.
- The audit finding that survives is plan 132's half of the doctrine: the map
  is JSON-only, no generated code. The widening is not "generated code
  patching to satisfy the typechecker" in the dismissible sense — it is the
  only mechanism that produces the correct mount-parented type surface, and it
  documents its anchors as fail-loud contracts (ADR 0067).
- The route-tree guard remains the weakest piece (a poll loop defending the
  widening against the generator). If it ever gets reworked, the upstream
  contribution to ask for is now precisely specified: **a generator option to
  emit virtual routes as types-only nodes with an explicit parent-route id** —
  the exact three things the widening hand-rolls (`FileRoutesBy*` keys,
  `getParentRoute`, value-free) as a config surface.

## STOP-condition check

The plan's STOP #1 ("virtual config replaces filesystem scanning instead of
augmenting it") technically did not fire — `physical` subtree nodes augment
fine. The failure was one level deeper: augmentation cannot express
mount-parented composition. The verdict lands as NO-GO under the operator's
adoption criterion rather than a plan STOP.
