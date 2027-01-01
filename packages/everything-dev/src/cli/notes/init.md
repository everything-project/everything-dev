Identity is deferred: `bos login` stamps `account` into the authored config; the first `bos deploy` derives the domain from it. Workspaces come from `bos imports add`.

```bash
bos init                                # delta-only bos.app.ts + scaffolding, then install
bos init my-app                         # positional = directory (and the app name)
bos init --extends bos://account/gateway my-app   # from a specific parent
bos init --no-install --json            # machine-readable result + timings
```
