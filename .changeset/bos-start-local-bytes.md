---
"everything-dev": minor
---

`bos start` now serves this checkout's built bytes through the production module topology instead of booting the published runtime. A local config source runs the deploy-shaped staleness-checked build train first, digests each built dist into a version manifest with locally computed SRI, serves the dists over an in-process loopback plane, and rewrites the authored slots to production pins — the unchanged production loading path (in-process host module, MF share scopes, SSR containers, compose digest) pointed at local bytes. Registry-identity starts (`BOS_ACCOUNT`/`BOS_GATEWAY`) keep booting published bytes bit-for-bit; `--published` requests that mode explicitly and fails loud without an identity; `--no-ssr` drops the SSR stamps (CSR-shell fallback); `--log-level` joins the start flag surface; the start summary names the byte source.
