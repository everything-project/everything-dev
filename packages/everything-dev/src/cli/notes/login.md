`bos login` opens a browser (one approval), and that single approval mints the **scoped publish delegate** (a deploy key: `bundles:write` plus the publish-scoped signing credential for the config's account/gateway), binds the account, persists the delegate in `.bos/session.json` (gitignored), and registers the OutLayer custody wallet — the agent-owned publish identity. `bos deploy` signs the config publish with the delegate and the relayer sponsors the gas. The same session also grants API access (`x-api-key` on `/api/*`, `/api/rpc/*`, `/api/mcp`); headless/CI signs with the same delegate (printed once as `BOS_STORAGE_API_KEY=…`), no alternative credential path exists. Local-key escape hatches exist only as ADR 0079's hidden self tier. Sessions/keys expire (90 days by default); re-login is non-destructive; a failed key leg exits 1.

```bash
bos login          # browser approval → scoped publish delegate + custody wallet in .bos/session.json
bos logout         # revoke the API key (best-effort) + delete the session handle
```
