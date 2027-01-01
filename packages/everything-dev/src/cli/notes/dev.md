A ui-local session renders through SSR without a flag (plan 078); `--no-ssr` opts out to a web-only build + CSR shell (`--ssr` is a compat no-op). Remote ui sessions keep the CSR shell — production renders unpinned remotes client-side too.

```bash
bos dev                   # full local (all services)
bos dev --api remote      # UI-only mode, use remote API
bos dev --ui remote       # API-only mode, use remote UI
bos dev --proxy           # local host proxies to remote API/UI
bos dev --remote-plugins auth --remote-plugins registry  # force specific plugins remote (repeatable flag)
```
