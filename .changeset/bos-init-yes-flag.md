---
"everything-dev": minor
---

`bos init --yes` (`-y`): skip prompts and scaffold from the defaults — extends the platform parent, derives the directory from the domain, and binds the account from your `bos login` session (or leaves it unbound to bind later). Flags the CLI compiler marks with an `alias` in `cliCommandMeta` now parse their short form via effect/cli `Flag.withAlias`. The landing page leads with the agent prompt — one copy pastes a talk-to-the-MCP walkthrough for starting or customizing an app — and demotes the terminal to a zero-install `npx everything-dev init` footnote (no global install, no placeholder domain, no redundant flags: `--extends` and `--account` were already prompt defaults/derived).
