---
"everything-dev": patch
---

Fix the published CLI failing to start under pnpm 10 with `ERR_MODULE_NOT_FOUND: better-near-auth` — external scaffolders driving `bos init` (e.g. vibestack's `--target everything-dev`) could not run the CLI at all. Two causes, both fixed: the device-login service imported one constant from `better-near-auth`, putting it on every command's module graph, and the package declared `better-near-auth` as both a dependency and an optional peer — pnpm 10 skips the install of dual declarations, so the import resolved to nothing. The constant is now local (pinned to `better-near-auth`'s value by a unit test), the optional-peer declarations are gone, and CI installs the packed tarball standalone under npm, pnpm 10, and the workspace pnpm, running `bos init --help` and a real `init --no-install` (#1435).
