---
"everything-dev": patch
---

The registry primitive (`everything-dev/registry`) no longer drags plugin build tooling into its consumers' bundles: `resolution/init-source` and `registry/published` import the config machinery through `./load` instead of the `everything-dev/config` barrel, the auth-mirror helper moves from `services/dev/service-descriptor` into `registry/dag` (service-descriptor re-exports it), and the extends-walk machinery extracts to `resolution/walk` (session re-exports it). A new narrow `everything-dev/config/merge` subpath exports `mergeBosConfigWithExtends`/`resolveExtendsRef`; the registry plugin's import surface switches to it. Registry's deploy-shaped bundle drops from 2587 to 1078 modules (30.9 MB → 17.4 MB) with zero `@rsbuild/core`/`tsx`/`esbuild` modules — a static import-graph guard pins the conformance.
