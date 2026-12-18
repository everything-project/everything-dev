---
"everything-dev": patch
---

Replace the Vite-only `import.meta.env.DEV` dev check in `ui/hydrate` with `process.env.NODE_ENV !== "production"`, which every supported consumer understands (rsbuild/rspack bundles define it statically; vitest and plain Node provide it natively). The CJS dist of `ui/hydrate` no longer carries an `import.meta` that the bundler silently replaces with an empty object — the `EMPTY_IMPORT_META` build warning is gone.
