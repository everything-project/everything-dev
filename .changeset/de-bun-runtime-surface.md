---
"better-near-auth": patch
"everything-dev": patch
---

De-Bun the runtime surface: drop the vestigial `@types/bun: latest` devDependency from better-near-auth (its tsconfig only ever loaded node types, and the hoist silently supplied Bun globals to unrelated workspaces), declare the client bootstrap's `import.meta.env.DEV` ambiently in everything-dev's ui entry so the shipped types are self-contained, and remove the dead Bun.gc branch from the host health route (#1775, #1777). Nothing runs the host under Bun — the runtime is Node and the framework bans Bun (ADR 0026).
