---
"every-plugin": patch
---

SSR ui builds resolve the critical UI singletons from the running process instead of negotiating them through the share scope (#1590). The node environment's externals gain every critical package entry in `UI_SHARED_DEPS` (react, react-dom, @orpc/client, @orpc/contract, @tanstack/react-query, @tanstack/react-router, @lingui/core, @lingui/react — `UI_NODE_SSR_EXTERNALS`, derived from the spec): `@module-federation/node` evaluates containers with the host process's real require, so an externalized singleton is one instance by require-cache — immune to container-init ordering and generation state. Core and plugin ui node builds share the list, so the provider ships no bundled fallback either; one react per SSR process, by construction. The browser contract is untouched: the web environment keeps `import: false` sharing.
