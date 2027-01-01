`--packages` accepts a comma-separated key list, `all` (default), or `local`. `local` selects only entries whose `development` field starts with `local:`, so the build set auto-tracks whatever apps and plugins live in this repo. CI deploy invokes `bos deploy --packages local` instead of a hand-maintained CSV. (`--deploy` is retired on build — `bos deploy` runs the full train.)

```bash
bos build                       # build all workspaces
bos build --packages ui,api     # build specific packages (csv)
bos build --packages local      # build only workspaces whose development starts with local:
bos build --force               # force a rebuild
```
